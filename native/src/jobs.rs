//! Durable connection between an MCP job and exactly one worker attempt.
//! The Node registry derives ownership at admission. Only a scoped hash and
//! resource identifiers enter this journal. No bearer tokens or build input.
use crate::{Tool, id};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

// Only correlation identifiers may be retained, never the full Node view
// (which can carry logs, tool arguments, role grants and credentials).
#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Execution {
    pub parent_id: Option<String>,
    pub revision: Option<String>,
    pub registry_revision: Option<String>,
    pub trace_id: Option<String>,
    pub span_id: Option<String>,
    pub process_id: Option<u32>,
    pub started_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Binding {
    pub owner: String,
    pub job: String,
    pub workspace: String,
    pub target_revision: String,
    pub profile: Tool,
    #[serde(default)]
    pub context: Execution,
}
fn valid_job(job: &str) -> bool {
    (8..=64).contains(&job.len()) && job.bytes().all(|c| c.is_ascii_alphanumeric())
}

pub(crate) fn schema(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE native_jobs(
        run TEXT PRIMARY KEY REFERENCES dispatch(run), owner TEXT NOT NULL, job TEXT NOT NULL,
        workspace TEXT NOT NULL, target_revision TEXT NOT NULL, profile TEXT NOT NULL,
        UNIQUE(owner,job)) STRICT;",
    )?;
    Ok(())
}

impl Binding {
    pub fn bind(&self, db: &Connection, run: &str) -> Result<()> {
        ensure!(
            id(&self.owner)
                && id(&self.target_revision)
                && valid_job(&self.job)
                && (1..=256).contains(&self.workspace.len())
                && !matches!(self.workspace.as_str(), "." | "..")
                && self
                    .workspace
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
            "invalid job binding"
        );
        let context = serde_json::to_string(&self.context)?;
        ensure!(context.len() <= 1024, "execution metadata too long");
        db.execute(
            "INSERT INTO native_jobs(run,owner,job,workspace,target_revision,profile,context) VALUES(?,?,?,?,?,?,?)",
            params![
                run,
                self.owner,
                self.job,
                self.workspace,
                self.target_revision,
                serde_json::to_string(&self.profile)?, context
            ],
        )?;
        Ok(())
    }
}

pub(crate) struct Job {
    job: String,
    context: Execution,
    pub run: String,
    pub scope: String,
    pub profile: Tool,
    pub workspace: String,
    pub target: String,
    pub worker: String,
    pub manifest: String,
    pub target_revision: String,
    state: String,
    active: bool,
    cancel: bool,
    cleanup: bool,
    pub ready: bool,
    report: Option<bool>,
    created: u64,
    updated: u64,
    generation: u64,
    acknowledged: bool,
    files: u64,
    uploaded: u64,
    events: Vec<Value>,
    route_usage: Vec<Value>,
    admission: Option<crate::admission::Admission>,
    postgres: Option<crate::database::Receipt>,
    lease: Option<crate::leases::Reference>,
}
const SELECT: &str = "SELECT d.run,d.scope,j.profile,j.workspace,d.target,d.worker,d.manifest,j.target_revision,
         d.state,d.active,d.cancel,d.pending,r.ready,d.created,d.updated,d.generation,d.ack,d.files,d.uploaded,j.job,j.context,
         (SELECT json_group_array(json(stats)) FROM route_usage u WHERE u.run=d.run),
         COALESCE((SELECT stats FROM admissions a WHERE a.run=d.run),'null'),COALESCE((SELECT stats FROM database_receipts WHERE run=d.run),'null'),COALESCE((SELECT stats FROM lease_receipts WHERE run=d.run),'null') FROM native_jobs j JOIN dispatch d ON d.run=j.run LEFT JOIN receipts r ON r.run=d.run";

pub(crate) fn decode<T: serde::de::DeserializeOwned>(
    r: &rusqlite::Row<'_>,
    column: usize,
) -> rusqlite::Result<T> {
    serde_json::from_str(&r.get::<_, String>(column)?).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(column, rusqlite::types::Type::Text, Box::new(e))
    })
}
fn read(r: &rusqlite::Row<'_>) -> rusqlite::Result<Job> {
    let report: Option<bool> = r.get(12)?;
    Ok(Job {
        run: r.get(0)?,
        scope: r.get(1)?,
        profile: decode(r, 2)?,
        workspace: r.get(3)?,
        target: r.get(4)?,
        worker: r.get(5)?,
        manifest: r.get(6)?,
        target_revision: r.get(7)?,
        state: r.get(8)?,
        active: r.get(9)?,
        cancel: r.get(10)?,
        cleanup: r.get(11)?,
        ready: report == Some(true),
        report,
        created: r.get(13)?,
        updated: r.get(14)?,
        generation: r.get(15)?,
        acknowledged: r.get(16)?,
        files: r.get(17)?,
        uploaded: r.get(18)?,
        job: r.get(19)?,
        context: decode(r, 20)?,
        route_usage: decode(r, 21)?,
        admission: decode(r, 22)?,
        postgres: decode(r, 23)?,
        lease: decode(r, 24)?,
        events: vec![],
    })
}

pub(crate) struct Page {
    pub records: Vec<Job>,
    pub retired: Vec<String>,
}

// Include older local projections in the same read, so a stale running
// record cannot survive the merge just because it fell outside the page.
pub(crate) fn list(
    db: &Connection,
    owner: &str,
    worker: &str,
    limit: usize,
    jobs: &[String],
) -> Result<Page> {
    ensure!(
        id(owner)
            && (1..=500).contains(&limit)
            && jobs.len() <= 600
            && jobs.iter().all(|j| valid_job(j)),
        "invalid execution page"
    );
    let mut stmt=db.prepare(&format!("{SELECT} WHERE j.rowid IN (
        SELECT rowid FROM (SELECT n.rowid AS rowid FROM native_jobs n JOIN dispatch d ON d.run=n.run
          WHERE n.owner=?1 AND d.worker=?2 ORDER BY n.rowid DESC LIMIT ?3)
        UNION SELECT rowid FROM native_jobs WHERE owner=?1 AND job IN (SELECT value FROM json_each(?4))
    ) AND j.owner=?1 ORDER BY j.rowid DESC"))?;
    let mut page = Page {
        records: Vec::new(),
        retired: Vec::new(),
    };
    for row in stmt.query_map(
        params![owner, worker, limit, serde_json::to_string(jobs)?],
        read,
    )? {
        let job = row?;
        if job.worker == worker {
            page.records.push(job);
        } else {
            page.retired.push(job.job);
        }
    }
    Ok(page)
}
pub(crate) fn lookup(db: &Connection, owner: &str, job: &str, worker: &str) -> Result<Option<Job>> {
    ensure!(id(owner) && valid_job(job), "invalid job identity");
    let row = db
        .query_row(
            &format!("{SELECT} WHERE j.owner=? AND j.job=?"),
            params![owner, job],
            read,
        )
        .optional()?;
    let Some(mut item) = row else { return Ok(None) };
    // Returning None would allow a stale Node record to masquerade as
    // local work after the operator switches to a different worker.
    ensure!(item.worker == worker, "job belongs to a retired worker");
    let mut stmt =
        db.prepare("SELECT seq,state,at FROM transitions WHERE run=? ORDER BY seq LIMIT 64")?;
    item.events = stmt
        .query_map([&item.run], |r| {
            Ok(json!({"seq":r.get::<_,u64>(0)?,
        "state":r.get::<_,String>(1)?,"at":r.get::<_,u64>(2)?}))
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(item))
}
impl Job {
    pub fn cancellable(&self) -> bool {
        self.active && !self.cleanup
    }
    pub fn completed(&self) -> bool {
        self.ready && matches!(self.state.as_str(), "finished" | "timeout")
    }
    pub fn binding(&self) -> Value {
        json!({"workspace":self.workspace,"target":self.target,"worker":self.worker,
            "scope":self.scope,"run":self.run,"targetRevision":self.target_revision})
    }

    fn state(&self, verified: bool) -> (&'static str, &'static str) {
        if self.active && self.cancel {
            ("cancelling", "pending")
        } else if self.active || self.report == Some(false) {
            ("running", "pending")
        } else {
            match self.state.as_str() {
                "finished" | "timeout" if self.ready && verified => ("done", "completed"),
                "cancelled" => ("cancelled", "cancelled"),
                "failed" | "rejected" | "aborted" => ("failed", "failed"),
                _ => ("interrupted", "unknown"),
            }
        }
    }

    // Execution completion describes the worker lifecycle only. Reading a
    // test verdict still requires job_get and full evidence verification.
    pub fn execution(&self) -> Value {
        let (state, outcome) = self.state(true);
        let pending = outcome == "pending";
        let started = self.context.started_ms.unwrap_or(self.created * 1000);
        let mut v = json!({"id":format!("job:{}",self.job),"job":self.job,"kind":"job","source":"job",
            "state":state,"outcome":outcome,"canCancel":self.cancellable() && !self.cancel,
            "resources":u8::from(self.active || self.cleanup),"children":0,"startedMs":started,
            "workspace":self.workspace,"target":self.target,
            "remote":{"worker":self.worker,"run":self.run,"generation":self.generation,
                "manifest":self.manifest,"profile":self.profile,"state":self.state,
                "acknowledged":self.acknowledged,"cleanupPending":self.cleanup,
                "cancelPending":self.active && self.cancel,
                "reportState":self.report.map(|r|if r{"ready"}else{"receiving"})}});
        if self.admission.is_some() {
            v["remote"]["admission"] = json!(self.admission);
        }
        if !self.route_usage.is_empty() {
            v["remote"]["routeUsage"] = json!(self.route_usage);
        }
        if !pending {
            v["endedMs"] = json!((self.updated * 1000).max(started));
        }
        for (k, value) in json!(self.context).as_object().unwrap() {
            if !value.is_null() {
                v[k] = value.clone();
            }
        }
        v
    }

    pub fn view(&self, job: &str, summary: Option<Value>) -> Value {
        let (state, outcome) = self.state(summary.is_some());
        let mut v = json!({"id":job,"executionId":format!("job:{job}"),"state":state,"outcome":outcome,
        "title":format!("tests in {}",self.workspace),"workspace":self.workspace,"target":self.target,
        "started":self.created,"updated":self.updated,"remote":{
            "worker":self.worker,"run":self.run,"manifest":self.manifest,"profile":self.profile,
            "generation":self.generation,"state":self.state,"acknowledged":self.acknowledged,
            "files":self.files,"uploaded":self.uploaded,"cleanupPending":self.cleanup,
            "cancelPending":self.active && self.cancel,"reportState":self.report.map(|r|if r{"ready"}else{"receiving"}),
            "events":self.events
        }});
        if self.admission.is_some() {
            v["remote"]["admission"] = json!(self.admission);
        }
        if !self.route_usage.is_empty() {
            v["remote"]["routeUsage"] = json!(self.route_usage);
        }
        if state == "done" {
            if let Some(mut result) = summary {
                result["workspace"] = json!(self.workspace);
                result["recovered"] = json!(true);
                result["execution"] = json!({"id":self.target,"manifestSha256":self.target_revision,
                    "host":{"placement":"remote","worker":self.worker,"run":self.run,"generation":self.generation,
                        "manifest":self.manifest,"uploaded":self.uploaded,"files":self.files}});
                if self.admission.is_some() {
                    result["execution"]["host"]["admission"] = json!(self.admission);
                }
                if self.postgres.is_some() {
                    result["execution"]["host"]["postgres"] = json!(self.postgres);
                }
                if self.lease.is_some() {
                    result["execution"]["host"]["serviceLease"] = json!(self.lease);
                }
                v["result"] = result;
            }
        } else if matches!(state, "failed" | "interrupted" | "cancelled") {
            v["error"] = json!(format!(
                "Remote test {}. Inspect the original run for evidence.",
                self.state
            ));
        }
        v
    }
}
