//! Durable connection between an MCP job and exactly one worker attempt.
//! The Node registry derives ownership at admission. Only a scoped hash and
//! resource identifiers enter this journal. No bearer tokens or build input.
use crate::{Tool, id};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Binding {
    pub owner: String,
    pub job: String,
    pub workspace: String,
    pub target_revision: String,
    pub profile: Tool,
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
        db.execute(
            "INSERT INTO native_jobs VALUES(?,?,?,?,?,?)",
            params![
                run,
                self.owner,
                self.job,
                self.workspace,
                self.target_revision,
                serde_json::to_string(&self.profile)?
            ],
        )?;
        Ok(())
    }
}

pub(crate) struct Job {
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
}
pub(crate) fn lookup(db: &Connection, owner: &str, job: &str, worker: &str) -> Result<Option<Job>> {
    ensure!(id(owner) && valid_job(job), "invalid job identity");
    let row=db.query_row("SELECT d.run,d.scope,j.profile,j.workspace,d.target,d.worker,d.manifest,j.target_revision,
         d.state,d.active,d.cancel,d.pending,r.ready,d.created,d.updated,d.generation,d.ack,d.files,d.uploaded
         FROM native_jobs j JOIN dispatch d ON d.run=j.run LEFT JOIN receipts r ON r.run=d.run
         WHERE j.owner=? AND j.job=? AND d.worker=?",params![owner,job,worker],|r|{
        let profile:String=r.get(2)?;
        let report:Option<bool>=r.get(12)?;
        Ok(Job{run:r.get(0)?,scope:r.get(1)?,profile:serde_json::from_str(&profile)
            .map_err(|e|rusqlite::Error::FromSqlConversionFailure(2,rusqlite::types::Type::Text,Box::new(e)))?,
            workspace:r.get(3)?,target:r.get(4)?,worker:r.get(5)?,manifest:r.get(6)?,target_revision:r.get(7)?,
            state:r.get(8)?,active:r.get(9)?,cancel:r.get(10)?,cleanup:r.get(11)?,ready:report==Some(true),
            report,created:r.get(13)?,updated:r.get(14)?,generation:r.get(15)?,acknowledged:r.get(16)?,
            files:r.get(17)?,uploaded:r.get(18)?,events:vec![]})
    }).optional()?;
    let Some(mut item) = row else { return Ok(None) };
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

    pub fn view(&self, job: &str, summary: Option<Value>) -> Value {
        let (state, outcome) = if self.active && self.cancel {
            ("cancelling", "pending")
        } else if self.active || self.report == Some(false) {
            ("running", "pending")
        } else {
            match self.state.as_str() {
                "finished" | "timeout" if self.ready && summary.is_some() => ("done", "completed"),
                "cancelled" => ("cancelled", "cancelled"),
                "failed" | "rejected" | "aborted" => ("failed", "failed"),
                _ => ("interrupted", "unknown"),
            }
        };
        let mut v = json!({"id":job,"executionId":format!("job:{job}"),"state":state,"outcome":outcome,
        "title":format!("tests in {}",self.workspace),"workspace":self.workspace,"target":self.target,
        "started":self.created,"updated":self.updated,"remote":{
            "worker":self.worker,"run":self.run,"manifest":self.manifest,"profile":self.profile,
            "generation":self.generation,"state":self.state,"acknowledged":self.acknowledged,
            "files":self.files,"uploaded":self.uploaded,"cleanupPending":self.cleanup,
            "cancelPending":self.active && self.cancel,"reportState":self.report.map(|r|if r{"ready"}else{"receiving"}),
            "events":self.events
        }});
        if state == "done" {
            if let Some(mut result) = summary {
                result["workspace"] = json!(self.workspace);
                result["recovered"] = json!(true);
                result["execution"] = json!({"id":self.target,"manifestSha256":self.target_revision,
                    "host":{"placement":"remote","worker":self.worker,"run":self.run,"generation":self.generation,
                        "manifest":self.manifest,"uploaded":self.uploaded,"files":self.files}});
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
