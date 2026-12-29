//! Durable worker admission, cancellation and result records. All state changes
//! and their event cursors commit together. Never store the Build request or
//! route capabilities. The worker's home lock excludes competing writers.
use crate::{
    Status, Transition, digest,
    evidence::{self, Artifact},
    id, now,
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
};

#[derive(Clone)]
pub(crate) struct Journal(Arc<Mutex<Connection>>);

fn event(tx: &Transaction<'_>, run: &str, state: &str) -> Result<()> {
    tx.execute(
        "INSERT INTO events(run,seq,state,at)
      SELECT ?1,coalesce(max(seq),0)+1,?2,?3 FROM events WHERE run=?1",
        params![run, state, now()],
    )?;
    Ok(())
}

fn insert(tx: &Transaction<'_>, run: &str, status: &Status, expires: u64) -> Result<()> {
    ensure!(id(run) && id(&status.manifest), "invalid receipt");
    let body = serde_json::to_vec(status)?;
    tx.execute(
        "INSERT INTO runs(id,scope,manifest,expires,state,pending,status,checksum)
        VALUES(?,?,?,?,?,?,?,?)",
        params![
            run,
            status.scope,
            status.manifest,
            expires,
            status.state,
            status.cleanup_pending,
            body,
            digest(&body)
        ],
    )?;
    event(tx, run, &status.state)
}

impl Journal {
    pub fn open(home: &Path) -> Result<Self> {
        let mut db = Connection::open(home.join("worker.sqlite"))?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        ensure!(
            (0..=3).contains(&version),
            "unsupported worker journal version"
        );
        db.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;",
        )?;
        if version == 0 {
            let tx = db.transaction()?;
            tx.execute_batch("CREATE TABLE runs(
              id TEXT PRIMARY KEY, scope TEXT NOT NULL, manifest TEXT NOT NULL, expires INTEGER NOT NULL,
              state TEXT NOT NULL, pending INTEGER NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0,
              status BLOB NOT NULL, checksum TEXT NOT NULL
            ) STRICT;
            CREATE UNIQUE INDEX scope_lease ON runs(scope)
              WHERE scope<>'' AND (state IN ('queued','running') OR pending=1);
            CREATE TABLE events(run TEXT NOT NULL REFERENCES runs(id),seq INTEGER NOT NULL,
              state TEXT NOT NULL,at INTEGER NOT NULL, PRIMARY KEY(run,seq)) STRICT;
            PRAGMA user_version=1;")?;
            // Older previews wrote one receipt per file. Import only once, in
            // the schema transaction, without modifying an existing file.
            let old = home.join("runs");
            if old.try_exists()? {
                for entry in fs::read_dir(old)? {
                    let file = entry?;
                    let run = file.file_name().to_string_lossy().to_string();
                    if !id(&run) {
                        continue;
                    }
                    ensure!(file.file_type()?.is_file(), "invalid legacy receipt");
                    let s: Status = serde_json::from_slice(&fs::read(file.path())?)?;
                    insert(&tx, &run, &s, 0)?;
                }
            }
            tx.commit()?;
        }
        if version < 2 {
            let tx = db.transaction()?;
            tx.execute_batch(
                "CREATE TABLE fences(scope TEXT PRIMARY KEY, generation INTEGER NOT NULL) STRICT;
               ALTER TABLE runs ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
               PRAGMA user_version=2;",
            )?;
            tx.commit()?;
        }
        if version < 3 {
            let tx = db.transaction()?;
            evidence::schema(&tx)?;
            tx.execute_batch("PRAGMA user_version=3;")?;
            tx.commit()?;
        }
        crate::database::schema(&db)?;
        Ok(Self(Arc::new(Mutex::new(db))))
    }

    pub fn accept(&self, run: &str, s: &Status, expires: u64, generation: u64) -> Result<()> {
        ensure!(generation > 0, "invalid generation");
        ensure!(s.state == "queued" && id(&s.scope), "invalid admission");
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        ensure!(
            tx.execute(
                "INSERT INTO fences(scope,generation) VALUES(?,?)
            ON CONFLICT(scope) DO UPDATE SET generation=excluded.generation
            WHERE excluded.generation>fences.generation",
                params![s.scope, generation]
            )? == 1,
            "stale worker generation"
        );
        insert(&tx, run, s, expires)?;
        tx.execute(
            "UPDATE runs SET generation=? WHERE id=?",
            params![generation, run],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn running(&self, run: &str) -> Result<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        ensure!(tx.execute("UPDATE runs SET state='running' WHERE id=? AND state='queued' AND cancelled=0 AND expires>?",params![run,now()])?==1,"dispatch cancelled or expired");
        event(&tx, run, "running")?;
        tx.commit()?;
        Ok(())
    }

    pub fn cancel(&self, run: &str) -> Result<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        if tx.execute("UPDATE runs SET cancelled=1 WHERE id=? AND cancelled=0 AND state IN ('queued','running')",[run])?==1 {
            event(&tx,run,"cancel_requested")?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn database(&self, b: &crate::Build) -> Result<Option<crate::database::Session>> {
        crate::database::Session::open(&self.0.lock().unwrap(), b)
    }
    pub fn databases(&self, owner: &str) -> Result<Vec<serde_json::Value>> {
        crate::database::list(&self.0.lock().unwrap(), owner)
    }
    pub fn expire_databases(&self) -> Result<()> {
        crate::database::purge(&self.0.lock().unwrap())
    }
    pub fn finish(&self, run: &str, s: &Status) -> Result<()> {
        self.publish(run, s, None)
    }
    pub fn publish(
        &self,
        run: &str,
        s: &Status,
        database: Option<&crate::database::Session>,
    ) -> Result<()> {
        ensure!(s.terminal(), "expected a terminal receipt");
        // The metadata and every part commit in the same transaction. A
        // cleanup retry reuses the already committed immutable bundle.
        let mut receipt = s.clone();
        let data = if let Some(meta) = &receipt.artifact {
            meta.validate()?;
            ensure!(receipt.reports.is_empty(), "ambiguous worker reports");
            None
        } else {
            let (meta, data) = Artifact::pack(&receipt.reports)?;
            receipt.reports.clear();
            receipt.artifact = Some(meta);
            Some(data)
        };

        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let (state, cancelled): (String, bool) = tx.query_row(
            "SELECT state,cancelled FROM runs WHERE id=? AND manifest=? AND scope=?",
            params![run, s.manifest, s.scope],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if let Some(session) = database {
            let mut metadata = session.receipt.clone();
            if !cancelled && s.state == "finished" && s.code == Some(0) && !s.cleanup_pending {
                if let Err(error) = session.commit(&tx) {
                    if error.is::<rusqlite::Error>() {
                        return Err(error);
                    }
                    receipt.state = "failed".into();
                    receipt.message = error.to_string();
                    metadata.saved_revision = None;
                    metadata.expires_at = None;
                }
            } else {
                metadata.saved_revision = None;
                metadata.expires_at = None;
            }
            receipt.postgres = Some(metadata);
        }
        let s = &receipt;
        let body = serde_json::to_vec(s)?;
        // A cancellation which commits before publication wins the race.
        let (body, next) = if cancelled && matches!(s.state.as_str(), "finished" | "failed") {
            let mut cancelled = s.clone();
            cancelled.state = "cancelled".into();
            cancelled.message = "cancelled before publication".into();
            (serde_json::to_vec(&cancelled)?, "cancelled")
        } else {
            (body, s.state.as_str())
        };
        let active = matches!(state.as_str(), "queued" | "running");
        if let Some(data) = data {
            let meta = s.artifact.as_ref().unwrap();
            for (n, part) in data.chunks(evidence::PART).enumerate() {
                evidence::put(&tx, run, meta, n, part)?;
            }
        }
        ensure!(
            tx.execute(
                "UPDATE runs SET state=?,pending=?,status=?,checksum=?
             WHERE id=? AND (state IN ('queued','running') OR (pending=1 AND state=?))",
                params![next, s.cleanup_pending, body, digest(&body), run, next]
            )? == 1,
            "terminal result already committed"
        );
        if active {
            event(&tx, run, next)?;
        }
        if active && s.cleanup_pending {
            event(&tx, run, "cleanup_pending")?;
        }
        if !active && !s.cleanup_pending {
            event(&tx, run, "cleanup_complete")?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get(&self, run: &str) -> Result<Option<Status>> {
        let row: Option<(String, Vec<u8>, String)> = self
            .0
            .lock()
            .unwrap()
            .query_row(
                "SELECT state,status,checksum FROM runs WHERE id=?",
                [run],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((state, body, checksum)) = row else {
            return Ok(None);
        };
        ensure!(
            digest(&body) == checksum,
            "worker receipt integrity failure"
        );
        let mut status: Status = serde_json::from_slice(&body)?;
        status.state = state;
        Ok(Some(status))
    }

    pub fn part(&self, run: &str, manifest: &str, sha: &str, n: usize) -> Result<Vec<u8>> {
        ensure!(id(run) && id(sha) && id(manifest), "invalid report request");
        let s = self.get(run)?.ok_or(crate::MissingRun)?;
        ensure!(
            s.terminal() && s.manifest == manifest,
            "incorrect report owner"
        );
        let meta = s
            .artifact
            .ok_or_else(|| anyhow::anyhow!("no report bundle"))?;
        ensure!(meta.sha256 == sha, "report digest mismatch");
        meta.length(n)?;
        evidence::get(&self.0.lock().unwrap(), run, &meta, n)?
            .ok_or_else(|| anyhow::anyhow!("missing report part"))
    }

    pub fn inline(&self, run: &str, s: &mut Status) -> Result<()> {
        if let Some(meta) = s.artifact.take() {
            meta.validate()?;
            let mut buf = Vec::with_capacity(meta.bytes);
            for n in 0..meta.parts.len() {
                buf.extend(self.part(run, &s.manifest, &meta.sha256, n)?);
            }
            s.reports = meta.unpack(&buf)?;
        }
        Ok(())
    }

    pub fn recover(&self) -> Result<Vec<String>> {
        let db = self.0.lock().unwrap();
        let mut stmt = db.prepare(
            "SELECT id FROM runs WHERE state IN ('queued','running') OR pending=1 ORDER BY rowid",
        )?;
        Ok(stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn events(&self, run: &str, after: u64) -> Result<Vec<Transition>> {
        let db = self.0.lock().unwrap();
        let mut stmt = db.prepare(
            "SELECT seq,state,at FROM events WHERE run=? AND seq>? ORDER BY seq LIMIT 64",
        )?;
        Ok(stmt
            .query_map(params![run, after], |r| {
                Ok(Transition {
                    seq: r.get(0)?,
                    state: r.get(1)?,
                    at: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nonce;
    fn queued() -> Status {
        Status {
            manifest: nonce(),
            scope: nonce(),
            state: "queued".into(),
            ..Default::default()
        }
    }

    #[test]
    fn cancellation_survives_reopen_and_wins_publication() {
        let home = tempfile::tempdir().unwrap();
        let run = nonce();
        let mut job = queued();
        {
            let journal = Journal::open(home.path()).unwrap();
            journal.accept(&run, &job, now() + 60, 1).unwrap();
            assert!(journal.accept(&run, &job, now() + 60, 1).is_err());
            assert!(journal.accept(&nonce(), &job, now() + 60, 2).is_err());
            journal.running(&run).unwrap();
            journal.cancel(&run).unwrap();
            journal.cancel(&run).unwrap();
        }
        let journal = Journal::open(home.path()).unwrap();
        assert_eq!(journal.recover().unwrap(), std::slice::from_ref(&run));
        assert!(journal.running(&run).is_err());
        job.state = "finished".into();
        journal.finish(&run, &job).unwrap();
        assert_eq!(journal.get(&run).unwrap().unwrap().state, "cancelled");
        assert!(journal.finish(&run, &job).is_err());
        assert!(journal.recover().unwrap().is_empty());
        let next = journal.events(&run, 2).unwrap();
        assert_eq!(next.len(), 2);
        assert_eq!(next[0].seq, 3);
        assert_eq!(next[0].state, "cancel_requested");
        assert_eq!(next[1].state, "cancelled");
        assert!(journal.events(&run, 4).unwrap().is_empty());
    }

    #[test]
    fn pending_cleanup_fences_cache_until_committed() {
        let home = tempfile::tempdir().unwrap();
        let journal = Journal::open(home.path()).unwrap();
        let run = nonce();
        let next = nonce();
        let mut job = queued();
        let mut other = queued();
        other.scope = job.scope.clone();
        journal.accept(&run, &job, now() + 60, 1).unwrap();
        journal.running(&run).unwrap();
        job.state = "failed".into();
        job.cleanup_pending = true;
        journal.finish(&run, &job).unwrap();
        assert!(journal.accept(&next, &other, now() + 60, 2).is_err());
        job.cleanup_pending = false;
        journal.finish(&run, &job).unwrap();
        assert_eq!(
            journal.events(&run, 4).unwrap()[0].state,
            "cleanup_complete"
        );
        assert!(journal.accept(&next, &other, now() + 60, 1).is_err());
        journal.accept(&next, &other, now() + 60, 2).unwrap();
        journal.cancel(&next).unwrap();
        assert!(journal.running(&next).is_err());
    }

    #[test]
    fn part_access_requires_matching_run_manifest_digest_and_index() {
        let dir = tempfile::tempdir().unwrap();
        let db = Journal::open(dir.path()).unwrap();
        let run = nonce();
        let mut job = queued();
        db.accept(&run, &job, now() + 60, 1).unwrap();
        db.running(&run).unwrap();
        job.reports = vec!["x".repeat(evidence::PART + 7)];
        job.state = "finished".into();
        db.finish(&run, &job).unwrap();
        let mut receipt = db.get(&run).unwrap().unwrap();
        assert!(receipt.reports.is_empty());
        let hash = receipt.artifact.as_ref().unwrap().sha256.clone();
        let m = &job.manifest;
        assert!(db.part(&nonce(), m, &hash, 0).is_err());
        assert!(db.part(&run, &nonce(), &hash, 0).is_err());
        assert!(db.part(&run, m, &nonce(), 0).is_err());
        assert!(db.part(&run, m, &hash, 2).is_err());
        assert_eq!(db.part(&run, m, &hash, 1).unwrap().len(), 11);
        db.inline(&run, &mut receipt).unwrap();
        assert_eq!(receipt.reports, job.reports);
    }
    #[test]
    fn legacy_import_rolls_back_and_corruption_never_returns_success() {
        let home = tempfile::tempdir().unwrap();
        let run = nonce();
        let old = home.path().join("runs");
        fs::create_dir(&old).unwrap();
        let file = old.join(&run);
        fs::write(&file, b"{").unwrap();
        assert!(Journal::open(home.path()).is_err());
        let mut s = queued();
        s.state = "finished".into();
        s.reports = vec!["original".into()];
        let body = serde_json::to_vec(&s).unwrap();
        fs::write(&file, &body).unwrap();
        let journal = Journal::open(home.path()).unwrap();
        assert_eq!(fs::read(&file).unwrap(), body);
        assert_eq!(journal.get(&run).unwrap().unwrap().reports, ["original"]);
        journal
            .0
            .lock()
            .unwrap()
            .execute("UPDATE runs SET status=zeroblob(4)", [])
            .unwrap();
        assert!(journal.get(&run).is_err());
    }
}
