//! One bounded summary per dispatch and configured route. The initial record
//! is durable before grant delivery. Do not retain destinations or payloads.
use crate::{dispatch::Dispatches, now};
use anyhow::{Result, ensure};
use serde_json::json;
use std::sync::{
    OnceLock,
    atomic::{AtomicU64, Ordering::Relaxed},
};
use tokio::time::Instant;

pub(crate) struct Audit {
    journal: Dispatches,
    run: String,
    route: String,
    issued: u64,
    start: Instant,
    pub sent: AtomicU64,
    pub received: AtomicU64,
    pub connections: AtomicU64,
    denied: AtomicU64,
    denial: OnceLock<&'static str>,
    closure: OnceLock<&'static str>,
}

impl Audit {
    pub fn begin(journal: Dispatches, run: &str, route: &str) -> Result<Self> {
        ensure!(
            (1..=64).contains(&route.len())
                && route
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
            "invalid route identifier"
        );
        let issued = now();
        journal.open_route(
            run,
            route,
            &json!({"route":route,"issued":issued,"state":"pending"}),
        )?;
        Ok(Self {
            journal,
            run: run.into(),
            route: route.into(),
            issued,
            start: Instant::now(),
            sent: Default::default(),
            received: Default::default(),
            connections: Default::default(),
            denied: Default::default(),
            denial: Default::default(),
            closure: Default::default(),
        })
    }
    pub fn deny(&self, reason: &'static str) {
        self.denied.fetch_add(1, Relaxed);
        let _ = self.denial.set(reason);
    }
    pub fn close(&self, reason: &'static str) {
        let _ = self.closure.set(reason);
    }
}

impl Drop for Audit {
    fn drop(&mut self) {
        // Only the last relay can finalize the totals. A crash or interrupted
        // write leaves a pending row which startup marks as unknown.
        let reason = self.closure.get().copied().unwrap_or("interrupted");
        let stats = json!({"route":self.route,"issued":self.issued,"state":reason,
            "durationMs":self.start.elapsed().as_millis(),"connections":self.connections.load(Relaxed),
            "bytesSent":self.sent.load(Relaxed),"bytesReceived":self.received.load(Relaxed),
            "denied":self.denied.load(Relaxed),"firstDenial":self.denial.get()});
        if self
            .journal
            .close_route(&self.run, &self.route, &stats)
            .is_err()
        {
            eprintln!("Cannot finalize route accounting for run {}", self.run);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nonce;
    #[test]
    fn audit_survives_restart_without_reopening_a_route() {
        let dir = tempfile::tempdir().unwrap();
        let db = Dispatches::open(dir.path()).unwrap();
        let (run, scope) = (nonce(), nonce());
        db.reserve(&run, &scope, "t", "lab", None).unwrap();
        assert!(Audit::begin(db.clone(), &run, "invalid?key").is_err());
        let entry = Audit::begin(db.clone(), &run, "orders-read").unwrap();
        entry.sent.fetch_add(245, Relaxed);
        entry.received.fetch_add(500, Relaxed);
        entry.deny("connection_limit");
        entry.close("interface_changed");
        entry.close("worker_terminal");
        drop(entry);
        db.open_route(&run, "second", &json!({"state":"pending","route":"second"}))
            .unwrap();
        drop(db);
        let db = Dispatches::open(dir.path()).unwrap();
        assert_eq!(db.history(&nonce(), "lab").unwrap()["runs"], json!([]));
        assert_eq!(db.history(&scope, "other").unwrap()["runs"], json!([]));
        let history = db.history(&scope, "lab").unwrap();
        let usage = history["runs"][0]["routeUsage"].as_array().unwrap();
        assert_eq!(usage.len(), 2);
        let entry = usage.iter().find(|r| r["route"] == "orders-read").unwrap();
        assert_eq!(entry["bytesSent"], 245);
        assert_eq!(entry["bytesReceived"], 500);
        assert_eq!(entry["state"], "interface_changed");
        assert_eq!(entry["firstDenial"], "connection_limit");
        assert_eq!(entry["denied"], 1);
        assert!(
            usage
                .iter()
                .any(|r| r["route"] == "second" && r["state"] == "interrupted")
        );
        assert!(Audit::begin(db, &run, "third").is_err());
    }
}
