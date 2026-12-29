//! Keep source coverage separate from a complete read of retained evidence.
//! The field order and depth match tool-output.facts in the compatibility server.
use super::{Query, compatibility};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::path::Path;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Facts {
    reasons: Vec<String>,
    omissions: Vec<String>,
    linked: usize,
    row_count: Option<usize>,
}
fn truth(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(v) => *v,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64() != Some(0.),
        _ => true,
    }
}
fn clipped(s: &str) -> bool {
    s.contains("[preview]")
        || s.contains("... (cut)")
        || [("[", " more chars]"), ("… (", " chars)")]
            .iter()
            .any(|(before, after)| {
                s.split(before).skip(1).any(|rest| {
                    let end = rest.bytes().take_while(u8::is_ascii_digit).count();
                    end > 0 && rest[end..].starts_with(after)
                })
            })
}
fn larger(a: &Value, b: &Value) -> bool {
    a.as_f64().zip(b.as_f64()).is_some_and(|(x, y)| x > y)
}
impl Facts {
    fn reason(&mut self, s: &str) {
        if !self.reasons.iter().any(|x| x == s) {
            self.reasons.push(s.to_string())
        }
    }
    fn omit(&mut self, s: &str) {
        if !self.omissions.iter().any(|x| x == s) {
            self.omissions.push(s.to_string())
        }
    }
    fn summary(self) -> Value {
        let partial = !self.reasons.is_empty() || !self.omissions.is_empty();
        let mut v = json!({"status":if partial{"partial"}else{"unknown"},"provenComplete":false});
        if partial {
            v["limits"] = if self.reasons.is_empty() {
                json!(["retained-output-partial"])
            } else {
                json!(self.reasons)
            };
            if !self.omissions.is_empty() {
                v["omitted"] = json!(self.omissions)
            }
        }
        v
    }
}
impl Query {
    pub(super) fn coverage(
        &self,
        v: &Value,
        root: &Path,
        scope: &str,
        stop: &CancellationToken,
        row_count: Option<usize>,
    ) -> Result<Value> {
        let mut facts = Facts {
            row_count,
            ..Default::default()
        };
        self.visit(v, 0, root, scope, stop, &mut facts)?;
        Ok(facts.summary())
    }

    fn more_details(
        &self,
        view: &str,
        parent: &Value,
        root: &Path,
        scope: &str,
        facts: &mut Facts,
    ) -> Result<bool> {
        // Only resolve local retained IDs. This never performs a network request.
        let Ok(base) = url::Url::parse(&self.public_url) else {
            return Ok(false);
        };
        let Ok(url) = base.join(view) else {
            return Ok(false);
        };
        if url.origin() != base.origin() {
            return Ok(false);
        }
        let mut segments = url.path().rsplit('/');
        let Some(id) = segments.next() else {
            return Ok(false);
        };
        if !matches!(
            segments.next(),
            Some("play" | "show" | "view" | "logs" | "pr" | "files" | "map" | "map-preview")
        ) {
            return Ok(false);
        }
        let Ok(f) = Self::file(root, id) else {
            return Ok(false);
        };
        facts.linked += 1;
        if facts.linked > 32 {
            return Err(compatibility());
        }
        let record = match Self::buffer(f).and_then(|b| self.parse(&b, scope, id)) {
            Ok(record) => record,
            Err(e)
                if e.downcast_ref::<super::Fault>()
                    .is_some_and(|f| f.code == "DT_NOT_FOUND") =>
            {
                return Ok(false);
            }
            Err(e) => return Err(e),
        };
        Ok(record["data"].as_object().is_some_and(|m| {
            m.iter().any(|(k, x)| {
                parent.get(k).is_none()
                    || x.as_array()
                        .zip(parent[k].as_array())
                        .is_some_and(|(a, b)| a.len() > b.len())
            })
        }))
    }

    fn visit(
        &self,
        v: &Value,
        depth: usize,
        root: &Path,
        scope: &str,
        stop: &CancellationToken,
        facts: &mut Facts,
    ) -> Result<()> {
        if depth > 8 {
            return Ok(());
        }
        ensure!(!stop.is_cancelled(), "cancelled");
        if let Some(items) = v.as_array() {
            for row in items {
                self.visit(row, depth + 1, root, scope, stop, facts)?
            }
        }
        let Some(obj) = v.as_object() else {
            return Ok(());
        };
        if depth < 3
            && let Some(view) = v["view"].as_str()
            && self.more_details(view, v, root, scope, facts)?
        {
            facts.omit("retained-details")
        }
        if ["truncated", "previewTruncated", "summaryTruncated"]
            .iter()
            .any(|k| v[*k] == true)
        {
            facts.reason("source-or-tool-limit")
        }
        if v["sourceCoverage"]["status"] == "partial" {
            if let Some(limits) = v["sourceCoverage"]["limits"]
                .as_array()
                .filter(|l| !l.is_empty())
            {
                if limits.len() > 512 {
                    return Err(compatibility());
                }
                for reason in limits {
                    facts.reason(reason.as_str().ok_or_else(compatibility)?)
                }
            } else {
                facts.reason("incomplete-source")
            }
        }
        if v["complete"] == false && !truth(&v["completeScope"]) || v["traversalComplete"] == false
        {
            facts.reason("incomplete-source")
        }
        if v["completeScope"] == "retained-json-bytes" && !truth(&v["complete"]) {
            facts.omit("retained-json-bytes")
        }
        if (truth(&v["nextCursor"]) || truth(&v["continuation"])) && !truth(&v["completeScope"]) {
            facts.reason("more-pages")
        }
        if larger(&v["totalHits"], &v["total"]) {
            facts.reason("query-limit")
        }
        let positive = |x: &Value| x.as_f64().is_some_and(|n| n > 0.);
        if v["omitted"]
            .as_object()
            .is_some_and(|m| m.values().any(positive))
            || v["omitted"]
                .as_array()
                .is_some_and(|l| l.iter().any(positive))
        {
            facts.omit("tool-preview")
        }
        for key in [
            "rows", "results", "nodes", "edges", "fields", "tools", "scripts", "matches",
            "samples", "usedBy", "uses",
        ] {
            if let Some(a) = v[key].as_array() {
                let total = if matches!(key, "rows" | "results" | "tools" | "scripts" | "matches") {
                    &v["total"]
                } else {
                    &v[format!("{key}Total")]
                };
                let n = if key == "rows" && depth == 0 {
                    facts.row_count.unwrap_or(a.len())
                } else {
                    a.len()
                };
                if total.as_f64().is_some_and(|t| t > n as f64) {
                    facts.omit(key)
                }
            }
        }
        if larger(&v["total"], &v["shown"]) {
            facts.omit("items")
        }
        if v["lines"].is_number()
            && v["to"].is_number()
            && (larger(&v["lines"], &v["to"]) || v["from"].as_f64().is_some_and(|x| x > 1.))
        {
            facts.omit("lines")
        }
        for (k, x) in obj {
            if matches!(k.as_str(), "moreFailures" | "moreParts" | "usedByTotal") {
                let threshold = if k == "usedByTotal" {
                    v["usedBy"].as_array().map_or(0, Vec::len)
                } else {
                    0
                };
                if x.as_f64().is_some_and(|n| n > threshold as f64) {
                    facts.omit(k)
                }
            }
            if x.as_str().is_some_and(clipped) {
                facts.omit("text")
            }
            let retained = k == "value"
                && (v["completeScope"] == "retained-value" || v["retainedComplete"] == true);
            if !retained
                && !matches!(
                    k.as_str(),
                    "modelContext"
                        | "view"
                        | "read"
                        | "next"
                        | "inputSchema"
                        | "resultSchema"
                        | "rows"
                )
            {
                self.visit(x, depth + 1, root, scope, stop, facts)?
            }
        }
        Ok(())
    }
}
