//! Laptop journal. Receipts and verified report chunks cross the restart
//! boundary here. A replay can inspect or cancel, never issue a second POST.
use crate::{
    Status, digest,
    evidence::{self, Artifact},
    id, now,
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
};

#[derive(Clone)]
pub(crate) struct Dispatches(Arc<Mutex<Connection>>);

#[derive(Deserialize)]
struct Legacy {
    run: String,
    scope: String,
    target: String,
    worker: String,
    manifest: String,
    expires: u64,
    files: usize,
    uploaded: usize,
}

pub(crate) struct Pending {
    pub run: String,
    pub scope: String,
    pub cancel: bool,
    pub after: u64,
}

pub(crate) struct Record {
    pub imported: bool,
    pub manifest: String,
    pub cancel: bool,
    pub expires: u64,
    pub state: String,
}

impl Dispatches {
    // Older versions created this dedicated directory with the process umask.
    // Only the coordinator account should be able to read retained reports.
    pub fn private_dir(dir: &Path) -> Result<()> {
        fs::create_dir_all(dir)?;
        ensure!(
            fs::symlink_metadata(dir)?.is_dir(),
            "invalid coordinator journal directory"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let handle = fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
                .open(dir)?;
            if handle.metadata()?.permissions().mode() & 0o077 != 0 {
                handle.set_permissions(fs::Permissions::from_mode(0o700))?;
            }
        }
        Ok(())
    }

    pub fn open(dir: &Path) -> Result<Self> {
        Self::private_dir(dir)?;
        let mut db = Connection::open(dir.join("coordinator.sqlite"))?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        ensure!(
            (0..=4).contains(&version),
            "unsupported coordinator journal version"
        );
        db.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;",
        )?;
        let tx = db.transaction()?;
        if version == 0 {
            tx.execute_batch("CREATE TABLE dispatch(
                run TEXT PRIMARY KEY, scope TEXT NOT NULL, target TEXT NOT NULL, worker TEXT NOT NULL,
                generation INTEGER NOT NULL, manifest TEXT NOT NULL DEFAULT '', expires INTEGER NOT NULL DEFAULT 0,
                files INTEGER NOT NULL DEFAULT 0, uploaded INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL, active INTEGER NOT NULL, cancel INTEGER NOT NULL DEFAULT 0,
                ack INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0,
                created INTEGER NOT NULL, updated INTEGER NOT NULL,
                UNIQUE(scope,worker,generation)
            ) STRICT;
            CREATE UNIQUE INDEX one_active ON dispatch(worker,scope) WHERE active=1;
            CREATE INDEX outstanding ON dispatch(worker,active,updated);
            CREATE TABLE transitions(run TEXT REFERENCES dispatch(run),seq INTEGER NOT NULL,
                state TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(run,seq)) STRICT;
            PRAGMA user_version=1;")?;
            for entry in fs::read_dir(dir)? {
                let file = entry?;
                let run = file.file_name().to_string_lossy().to_string();
                if !id(&run) {
                    continue;
                }
                ensure!(
                    file.file_type()?.is_file(),
                    "invalid legacy dispatch record"
                );
                let r: Legacy = serde_json::from_slice(&fs::read(file.path())?)?;
                ensure!(
                    run == r.run && id(&r.scope) && id(&r.manifest),
                    "legacy receipt mismatch"
                );
                let cancel = file.path().with_extension("cancel").exists();
                // Old records had no generation. Assign local history slots.
                tx.execute("INSERT INTO dispatch(run,scope,target,worker,generation,manifest,expires,files,uploaded,state,active,cancel,created,updated)
                  SELECT ?1,?2,?3,?4,coalesce(max(generation),0)+1,?5,?6,?7,?8,'legacy',0,?9,0,0
                  FROM dispatch WHERE scope=?2 AND worker=?4",
                  params![run,r.scope,r.target,r.worker,r.manifest,r.expires,r.files,r.uploaded,cancel])?;
            }
        }
        if version < 2 {
            evidence::schema(&tx)?;
            tx.execute_batch(
                "CREATE TABLE receipts(
                run TEXT PRIMARY KEY REFERENCES dispatch(run), body BLOB NOT NULL,
                checksum TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0
            ) STRICT;
            CREATE INDEX transfers ON receipts(ready,run);
            PRAGMA user_version=2;",
            )?;
        }
        if version < 3 {
            crate::jobs::schema(&tx)?;
            tx.execute_batch("PRAGMA user_version=3;")?;
        }
        if version < 4 {
            tx.execute_batch(
                "ALTER TABLE native_jobs ADD COLUMN context TEXT NOT NULL DEFAULT '{}';
                CREATE INDEX owner_jobs ON native_jobs(owner);
                PRAGMA user_version=4;",
            )?;
        }
        // Additive extension to the v4 journal. No work is replayed here.
        tx.execute_batch("CREATE TABLE IF NOT EXISTS admissions(
            run TEXT PRIMARY KEY REFERENCES dispatch(run), stats TEXT NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS lease_receipts(
            run TEXT PRIMARY KEY REFERENCES dispatch(run),stats TEXT NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS database_receipts(
            run TEXT PRIMARY KEY REFERENCES dispatch(run),stats TEXT NOT NULL) STRICT;
            CREATE TABLE IF NOT EXISTS route_usage(
            run TEXT NOT NULL REFERENCES dispatch(run), route TEXT NOT NULL, stats TEXT NOT NULL,
            closed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(run,route)) STRICT;
            CREATE INDEX IF NOT EXISTS open_routes ON route_usage(closed) WHERE closed=0;
            UPDATE route_usage SET closed=1,stats=json_set(stats,'$.state','interrupted') WHERE closed=0;")?;
        // The only path from staging to POST commits 'unknown' before the
        // network write. Anything left staging never reached the worker.
        tx.execute(
            "UPDATE dispatch SET state=CASE WHEN cancel THEN 'cancelled' ELSE 'aborted' END,active=0,updated=? WHERE state='staging'",
            [now()],
        )?;
        tx.commit()?;
        Ok(Self(Arc::new(Mutex::new(db))))
    }

    pub fn reserve(
        &self,
        run: &str,
        scope: &str,
        target: &str,
        worker: &str,
        binding: Option<&crate::jobs::Binding>,
    ) -> Result<u64> {
        ensure!(id(run) && id(scope), "invalid run");
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let conflict: Option<String> = tx
            .query_row(
                "SELECT run FROM dispatch WHERE scope=? AND worker=? AND active=1",
                params![scope, worker],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(other) = conflict {
            anyhow::bail!("workspace reserved, inspect native run {other}")
        }
        let generation: u64 = tx.query_row(
            "INSERT INTO dispatch(run,scope,target,worker,generation,state,active,created,updated)
           SELECT ?1,?2,?3,?4,coalesce(max(generation),0)+1,'staging',1,?5,?5
           FROM dispatch WHERE scope=?2 AND worker=?4 RETURNING generation",
            params![run, scope, target, worker, now()],
            |r| r.get(0),
        )?;
        if let Some(job) = binding {
            job.bind(&tx, run)?;
        }
        tx.commit()?;
        Ok(generation)
    }

    pub fn prepare(
        &self,
        run: &str,
        manifest: &str,
        expires: u64,
        files: usize,
        uploaded: usize,
    ) -> Result<()> {
        ensure!(id(manifest), "invalid manifest");
        ensure!(self.0.lock().unwrap().execute("UPDATE dispatch SET state='unknown',manifest=?,expires=?,files=?,uploaded=?,updated=?
            WHERE run=? AND state='staging' AND cancel=0",params![manifest,expires,files,uploaded,now(),run])?==1,"dispatch cancelled");
        Ok(())
    }

    pub fn abort_stage(&self, run: &str) -> Result<()> {
        self.0.lock().unwrap().execute("UPDATE dispatch SET state=CASE WHEN cancel THEN 'cancelled' ELSE 'aborted' END, active=0,updated=? WHERE run=? AND state='staging'",params![now(),run])?;
        Ok(())
    }

    pub fn rejected(&self, run: &str) -> Result<()> {
        self.0.lock().unwrap().execute("UPDATE dispatch SET state='rejected',active=0,updated=? WHERE run=? AND state IN ('unknown','legacy') AND ack=0",params![now(),run])?;
        Ok(())
    }

    pub fn record(&self, run: &str, scope: &str, worker: &str, cancel: bool) -> Result<Record> {
        let db = self.0.lock().unwrap();
        let mut record=db.query_row("SELECT manifest,cancel,expires,state,created=0 FROM dispatch WHERE run=? AND scope=? AND worker=?",
            params![run,scope,worker],|r|Ok(Record{manifest:r.get(0)?,cancel:r.get(1)?,expires:r.get(2)?,state:r.get(3)?,imported:r.get(4)?})).optional()?
            .ok_or_else(||anyhow::anyhow!("unknown run in this scope"))?;
        if cancel && !record.cancel {
            record.cancel = db.execute("UPDATE dispatch SET cancel=1,updated=? WHERE run=? AND (active=1 OR state='legacy')",params![now(),run])? == 1;
        }
        Ok(record)
    }

    pub fn observe(&self, run: &str, s: &Status) -> Result<()> {
        ensure!(
            matches!(
                s.state.as_str(),
                "queued"
                    | "running"
                    | "finished"
                    | "failed"
                    | "cancelled"
                    | "timeout"
                    | "interrupted"
            ),
            "invalid worker state"
        );
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let (old, active, pending): (String, bool, bool) = tx.query_row(
            "SELECT state,active,pending FROM dispatch WHERE run=? AND manifest=?",
            params![run, s.manifest],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        for e in &s.events {
            ensure!(e.seq > 0 && e.state.len() < 64, "invalid event");
            tx.execute(
                "INSERT OR IGNORE INTO transitions VALUES(?,?,?,?)",
                params![run, e.seq, e.state, e.at],
            )?;
            ensure!(
                tx.query_row(
                    "SELECT state=? AND at=? FROM transitions WHERE run=? AND seq=?",
                    params![e.state, e.at, run, e.seq],
                    |r| r.get::<_, bool>(0)
                )?,
                "conflicting worker event"
            );
        }
        // An older poll or the delayed start response must never reopen a
        // terminal attempt or undo completed cleanup.
        let forward = if active {
            !(old == "running" && s.state == "queued")
                && (!pending || s.terminal() && old == s.state)
        } else {
            old == "legacy"
        };
        if forward
            && s.terminal()
            && let Some(pg) = &s.postgres
        {
            tx.execute(
                "INSERT OR IGNORE INTO database_receipts(run,stats) VALUES(?,?)",
                params![run, serde_json::to_string(pg)?],
            )?;
        }
        if forward && let Some(binding) = &s.lease {
            binding.validate()?;
            tx.execute(
                "INSERT OR IGNORE INTO lease_receipts(run,stats) VALUES(?,?)",
                params![run, serde_json::to_string(binding)?],
            )?;
        }
        if forward && let Some(admission) = &s.admission {
            tx.execute("INSERT INTO admissions(run,stats) VALUES(?,?) ON CONFLICT(run) DO UPDATE SET stats=excluded.stats
            WHERE json_extract(admissions.stats,'$.queueMs') IS NULL AND json_extract(excluded.stats,'$.queueMs') IS NOT NULL",params![run,serde_json::to_string(admission)?])?;
        }
        if forward && (old != s.state || pending != s.cleanup_pending) {
            tx.execute(
                "UPDATE dispatch SET state=?,ack=1,active=?,pending=?,updated=? WHERE run=?",
                params![
                    s.state,
                    !s.terminal() || s.cleanup_pending,
                    s.cleanup_pending,
                    now(),
                    run
                ],
            )?;
        }
        // Pin a terminal receipt before downloading. The reservation and
        // its transfer are independent: a slow download holds no build slot.
        if s.terminal()
            && !s.cleanup_pending
            && let Some(meta) = &s.artifact
        {
            meta.validate()?;
            ensure!(
                !s.cached
                    && s.reports.is_empty()
                    && s.events.len() <= 64
                    && s.events
                        .iter()
                        .enumerate()
                        .all(|(i, e)| e.seq == i as u64 + 1)
                    && s.events.iter().any(|e| e.state == s.state),
                "incomplete terminal receipt"
            );
            let body = serde_json::to_vec(s)?;
            ensure!(body.len() <= 1 << 20, "excessive receipt metadata");
            let checksum = digest(&body);
            tx.execute(
                "INSERT OR IGNORE INTO receipts(run,body,checksum)
                SELECT run,?1,?2 FROM dispatch WHERE run=?3 AND state=?4 AND active=0 AND scope=?5",
                params![body, checksum, run, s.state, s.scope],
            )?;
            ensure!(
                tx.query_row(
                    "SELECT checksum=? FROM receipts WHERE run=?",
                    params![checksum, run],
                    |r| r.get::<_, bool>(0)
                )?,
                "terminal receipt changed"
            );
        }
        tx.commit()?;
        Ok(())
    }

    pub fn receipt(
        &self,
        run: &str,
        scope: &str,
        worker: &str,
        manifest: &str,
    ) -> Result<Option<(Status, bool)>> {
        let row: Option<(Vec<u8>, String, bool)> = self
            .0
            .lock()
            .unwrap()
            .query_row(
                "SELECT r.body,r.checksum,r.ready FROM receipts r JOIN dispatch d ON d.run=r.run
             WHERE d.run=? AND d.scope=? AND d.worker=? AND d.manifest=?",
                params![run, scope, worker, manifest],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((body, hash, ready)) = row else {
            return Ok(None);
        };
        ensure!(
            digest(&body) == hash,
            "coordinator receipt integrity failure"
        );
        let s: Status = serde_json::from_slice(&body)?;
        ensure!(
            s.scope == scope && s.manifest == manifest && s.terminal() && !s.cleanup_pending,
            "mismatched cached result"
        );
        Ok(Some((s, ready)))
    }

    pub fn part(&self, run: &str, meta: &Artifact, n: usize) -> Result<Option<Vec<u8>>> {
        evidence::get(&self.0.lock().unwrap(), run, meta, n)
    }
    pub fn save_part(&self, run: &str, meta: &Artifact, n: usize, part: &[u8]) -> Result<()> {
        evidence::put(&self.0.lock().unwrap(), run, meta, n, part)
    }
    pub fn ready(&self, run: &str) -> Result<()> {
        ensure!(
            self.0
                .lock()
                .unwrap()
                .execute("UPDATE receipts SET ready=1 WHERE run=?", [run])?
                == 1,
            "missing report receipt"
        );
        Ok(())
    }

    pub fn open_route(&self, run: &str, route: &str, stats: &Value) -> Result<()> {
        let db = self.0.lock().unwrap();
        ensure!(
            db.execute(
                "INSERT INTO route_usage(run,route,stats)
            SELECT run,?,? FROM dispatch WHERE run=? AND state='staging' AND cancel=0 AND active=1",
                params![route, stats.to_string(), run]
            )? == 1,
            "route outside active dispatch"
        );
        Ok(())
    }
    pub fn close_route(&self, run: &str, route: &str, stats: &Value) -> Result<()> {
        let db = self.0.lock().unwrap();
        ensure!(
            db.execute(
                "UPDATE route_usage SET stats=?,closed=1 WHERE run=? AND route=? AND closed=0",
                params![stats.to_string(), run, route]
            )? == 1,
            "route already closed"
        );
        Ok(())
    }

    pub fn jobs(
        &self,
        owner: &str,
        worker: &str,
        limit: usize,
        jobs: &[String],
    ) -> Result<crate::jobs::Page> {
        crate::jobs::list(&self.0.lock().unwrap(), owner, worker, limit, jobs)
    }

    pub fn job(&self, owner: &str, job: &str, worker: &str) -> Result<Option<crate::jobs::Job>> {
        crate::jobs::lookup(&self.0.lock().unwrap(), owner, job, worker)
    }
    pub fn pending(&self, worker: &str) -> Result<Vec<Pending>> {
        let db = self.0.lock().unwrap();
        let mut stmt=db.prepare("SELECT run,scope,cancel,coalesce((SELECT max(seq) FROM transitions t WHERE t.run=d.run),0)
           FROM dispatch d WHERE worker=? AND ((active=1 AND state!='staging') OR (state='legacy' AND cancel=1)
           OR run IN (SELECT run FROM receipts WHERE ready=0)) ORDER BY active DESC,cancel DESC,created")?;
        Ok(stmt
            .query_map([worker], |r| {
                Ok(Pending {
                    run: r.get(0)?,
                    scope: r.get(1)?,
                    cancel: r.get(2)?,
                    after: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn history(&self, scope: &str, worker: &str) -> Result<Value> {
        ensure!(id(scope), "invalid scope");
        let db = self.0.lock().unwrap();
        let mut stmt=db.prepare("SELECT run,target,generation,manifest,expires,files,uploaded,state,active,cancel,ack,pending,created,updated,
            coalesce((SELECT max(seq) FROM transitions WHERE transitions.run=d.run),0),
            (SELECT CASE WHEN ready THEN 'ready' ELSE 'receiving' END FROM receipts WHERE receipts.run=d.run),
            (SELECT job FROM native_jobs WHERE native_jobs.run=d.run),
            (SELECT json_group_array(json(stats)) FROM route_usage u WHERE u.run=d.run),
            COALESCE((SELECT stats FROM admissions a WHERE a.run=d.run),'null') FROM dispatch d WHERE scope=? AND worker=? ORDER BY generation DESC LIMIT 50")?;
        let rows=stmt.query_map(params![scope,worker],|r|{
            let active:bool=r.get(8)?;
            Ok(json!({"run":r.get::<_,String>(0)?,"target":r.get::<_,String>(1)?,"worker":worker,
                "generation":r.get::<_,u64>(2)?,"manifest":r.get::<_,String>(3)?,"expires":r.get::<_,u64>(4)?,
                "files":r.get::<_,u64>(5)?,"uploaded":r.get::<_,u64>(6)?,"state":r.get::<_,String>(7)?,
                "active":active,"cancelPending":active&&r.get::<_,bool>(9)?,"acknowledged":r.get::<_,bool>(10)?,
                "cleanupPending":r.get::<_,bool>(11)?,"created":r.get::<_,u64>(12)?,"updated":r.get::<_,u64>(13)?,
                "lastSequence":r.get::<_,u64>(14)?,"reportState":r.get::<_,Option<String>>(15)?,"job":r.get::<_,Option<String>>(16)?,"routeUsage":crate::jobs::decode::<Value>(r,17)?,"admission":crate::jobs::decode::<Value>(r,18)?}))
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"runs":rows,"limit":50,"source":"coordinator"}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Transition, nonce};

    #[cfg(unix)]
    #[test]
    fn upgrade_private_storage_without_changing_parent_or_following_links() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("native-runs");
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        let link = home.path().join("link");
        symlink(&dir, &link).unwrap();
        assert!(Dispatches::open(&link).is_err());
        assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o755);
        let before = home.path().metadata().unwrap().permissions();
        Dispatches::open(&dir).unwrap();
        assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(home.path().metadata().unwrap().permissions(), before);
    }

    #[test]
    fn one_attempt_per_owned_job_across_restart() {
        let home = tempfile::tempdir().unwrap();
        let (run, scope, other, rejected) = (nonce(), nonce(), nonce(), nonce());
        let binding = crate::jobs::Binding {
            owner: nonce(),
            job: "sample123".into(),
            profile: crate::Tool::Node,
            workspace: "w1".into(),
            target_revision: nonce(),
            context: crate::jobs::Execution {
                parent_id: Some("parent".into()),
                ..Default::default()
            },
        };
        {
            let d = Dispatches::open(home.path()).unwrap();
            d.reserve(&run, &scope, "t", "lab", Some(&binding)).unwrap();
            d.prepare(&run, &nonce(), now() + 60, 10, 3).unwrap();
            assert!(
                d.reserve(&rejected, &other, "t", "lab", Some(&binding))
                    .is_err()
            );
            // A duplicate job did not even consume a generation.
            assert_eq!(d.reserve(&rejected, &other, "t", "lab", None).unwrap(), 1);
        }
        let d = Dispatches::open(home.path()).unwrap();
        assert!(d.job(&nonce(), &binding.job, "lab").unwrap().is_none());
        assert!(d.job(&binding.owner, &binding.job, "other").is_err());
        let job = d.job(&binding.owner, &binding.job, "lab").unwrap().unwrap();
        assert_eq!(job.scope, scope);
        assert_eq!(job.run, run);
        assert_eq!(job.binding()["targetRevision"], binding.target_revision);
        assert_eq!(job.view(&binding.job, None)["state"], "running");
        d.record(&run, &scope, "lab", true).unwrap();
        let job = d.job(&binding.owner, &binding.job, "lab").unwrap().unwrap();
        assert_eq!(job.view(&binding.job, None)["state"], "cancelling");
        drop(d);
        let d = Dispatches::open(home.path()).unwrap();
        let page = d.jobs(&binding.owner, "lab", 1, &[]).unwrap();
        let view = page.records[0].execution();
        assert_eq!(view["state"], "cancelling");
        assert_eq!(view["canCancel"], false);
        assert_eq!(view["remote"]["cancelPending"], true);
        assert_eq!(view["parentId"], "parent");
        assert!(view.get("endedMs").is_none());
    }

    #[test]
    fn upgrade_v3_and_page_only_owned_executions() {
        let home = tempfile::tempdir().unwrap();
        let owner = nonce();
        let older = nonce();
        let latest = nonce();
        let bind = |job: &str| crate::jobs::Binding {
            job: job.into(),
            owner: owner.clone(),
            profile: crate::Tool::Node,
            workspace: "w1".into(),
            target_revision: nonce(),
            context: Default::default(),
        };
        {
            let d = Dispatches::open(home.path()).unwrap();
            d.reserve(&older, &nonce(), "t", "lab", Some(&bind("older123")))
                .unwrap();
            // Recreate a journal from before execution correlation was added.
            d.0.lock()
                .unwrap()
                .execute_batch(
                    "DROP INDEX owner_jobs;
                ALTER TABLE native_jobs DROP COLUMN context; PRAGMA user_version=3;",
                )
                .unwrap();
        }
        let d = Dispatches::open(home.path()).unwrap();
        d.reserve(&latest, &nonce(), "t", "lab", Some(&bind("latest123")))
            .unwrap();
        d.reserve(
            &nonce(),
            &nonce(),
            "t",
            "elsewhere",
            Some(&bind("other123")),
        )
        .unwrap();
        let foreign = crate::jobs::Binding {
            owner: nonce(),
            ..bind("foreign123")
        };
        d.reserve(&nonce(), &nonce(), "t", "lab", Some(&foreign))
            .unwrap();
        let local = vec![
            "older123".into(),
            "latest123".into(),
            "other123".into(),
            "foreign123".into(),
        ];
        assert!(
            d.jobs(&nonce(), "lab", 500, &local)
                .unwrap()
                .records
                .is_empty()
        );
        assert!(d.jobs(&owner, "lab", 501, &[]).is_err());
        assert!(d.jobs(&owner, "lab", 50, &["bad/id".into()]).is_err());
        assert_eq!(d.jobs(&owner, "lab", 1, &[]).unwrap().records.len(), 1);
        let page = d.jobs(&owner, "lab", 1, &local).unwrap();
        assert_eq!(page.retired, ["other123"]);
        let page = page.records;
        assert_eq!(page.len(), 2);
        assert_eq!(page[0].run, latest);
        assert_eq!(page[1].run, older);
        let old = page[1].execution();
        assert_eq!(old["id"], "job:older123");
        assert_eq!(old["state"], "failed");
        assert!(old["startedMs"].is_u64() && old["endedMs"].is_u64());
        assert!(old.get("parentId").is_none());
    }

    #[test]
    fn restart_aborts_only_unsent_work_and_retains_cancellation() {
        let home = tempfile::tempdir().unwrap();
        let (sent, unsent, scope, other, manifest) = (nonce(), nonce(), nonce(), nonce(), nonce());
        {
            let d = Dispatches::open(home.path()).unwrap();
            assert_eq!(d.reserve(&sent, &scope, "t", "lab", None).unwrap(), 1);
            d.prepare(&sent, &manifest, now() + 60, 10, 3).unwrap();
            assert!(d.record(&sent, &other, "lab", true).is_err());
            assert!(!d.record(&sent, &scope, "lab", false).unwrap().cancel);
            d.record(&sent, &scope, "lab", true).unwrap();
            d.reserve(&unsent, &other, "t", "lab", None).unwrap();
        }
        let d = Dispatches::open(home.path()).unwrap();
        assert_eq!(
            d.record(&unsent, &other, "lab", false).unwrap().state,
            "aborted"
        );
        let p = d.pending("lab").unwrap();
        assert_eq!(p.len(), 1);
        assert!(p[0].cancel);
        assert_eq!(p[0].run, sent);
        assert!(d.pending("different-worker").unwrap().is_empty());
        assert!(d.reserve(&nonce(), &scope, "t", "lab", None).is_err());
        let mut s = Status {
            manifest,
            state: "cancelled".into(),
            events: vec![Transition {
                seq: 1,
                state: "queued".into(),
                at: now(),
            }],
            ..Default::default()
        };
        d.observe(&sent, &s).unwrap();
        s.state = "running".into();
        d.observe(&sent, &s).unwrap();
        assert_eq!(
            d.record(&sent, &scope, "lab", false).unwrap().state,
            "cancelled"
        );
        s.events[0].state = "finished".into();
        assert!(d.observe(&sent, &s).is_err());
        assert_eq!(d.reserve(&nonce(), &scope, "t", "lab", None).unwrap(), 2);
        let history = d.history(&scope, "lab").unwrap();
        assert_eq!(history["runs"][1]["lastSequence"], 1);
    }

    #[test]
    fn cancellation_before_post_and_pending_cleanup_fence_the_scope() {
        let home = tempfile::tempdir().unwrap();
        let d = Dispatches::open(home.path()).unwrap();
        let (run, scope) = (nonce(), nonce());
        d.reserve(&run, &scope, "t", "lab", None).unwrap();
        d.record(&run, &scope, "lab", true).unwrap();
        assert!(d.prepare(&run, &nonce(), now() + 60, 1, 1).is_err());
        d.abort_stage(&run).unwrap();
        assert!(d.pending("lab").unwrap().is_empty());
        let next = nonce();
        let mut status = Status {
            manifest: nonce(),
            state: "failed".into(),
            cleanup_pending: true,
            ..Default::default()
        };
        d.reserve(&next, &scope, "t", "lab", None).unwrap();
        d.prepare(&next, &status.manifest, now() + 60, 1, 1)
            .unwrap();
        d.observe(&next, &status).unwrap();
        assert!(d.reserve(&nonce(), &scope, "t", "lab", None).is_err());
        status.cleanup_pending = false;
        d.observe(&next, &status).unwrap();
        assert_eq!(d.reserve(&nonce(), &scope, "t", "lab", None).unwrap(), 3);
    }
}
