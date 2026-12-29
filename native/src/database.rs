//! Per-workspace logical PostgreSQL checkpoints. Only the worker sees dump
//! bytes. Restore always targets a new, isolated cluster, even for writers.
use crate::{Build, digest, id, now};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

const LIMIT: usize = 32 << 20;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Fresh,
    Persistent,
    Template,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed_path: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prepare_only: bool,
    pub mode: Mode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_ms: Option<u64>,
}
impl Choice {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.prepare_only || (self.mode == Mode::Persistent && self.seed_path.is_some()),
            "prepare_only requires a persistent database and seed_path"
        );
        ensure!(
            self.seed_path
                .as_ref()
                .is_none_or(|p| crate::artifacts::relative(p)
                    && (p.ends_with(".sql") || p.ends_with(".dump"))),
            "seed_path must be a relative .sql or .dump file"
        );
        if self.mode == Mode::Fresh {
            ensure!(
                self.name.is_none() && self.revision.is_none() && self.ttl_ms.is_none(),
                "fresh takes no database options"
            );
            return Ok(());
        }
        ensure!(
            self.name
                .as_ref()
                .is_some_and(|s| (1..=48).contains(&s.len())
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))),
            "invalid saved database name"
        );
        ensure!(
            self.revision
                .as_ref()
                .is_none_or(|s| id(s) || self.mode == Mode::Persistent && s == "new"),
            "invalid database revision"
        );
        ensure!(
            self.ttl_ms
                .is_none_or(|n| self.mode == Mode::Persistent && (60000..=604800000).contains(&n)),
            "invalid database retention"
        );
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub prepare_only: bool,
    pub mode: Mode,
    pub name: Option<String>,
    pub source_revision: Option<String>,
    pub saved_revision: Option<String>,
    pub expires_at: Option<u64>,
}
pub struct Session {
    owner: String,
    pub receipt: Receipt,
    bytes: Vec<u8>,
    ttl: u64,
}

pub fn schema(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS pg_snapshots(
      owner TEXT NOT NULL,name TEXT NOT NULL,revision TEXT NOT NULL,expires INTEGER NOT NULL,
      checksum TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(owner,name)) STRICT;",
    )?;
    purge(db)
}
pub fn purge(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM pg_snapshots WHERE expires<=?", [now()])?;
    Ok(())
}
pub fn owner(scope: &str, principal: &str) -> Result<String> {
    ensure!(id(scope) && id(principal), "missing database owner");
    Ok(digest(format!("postgres-v1/{scope}/{principal}")))
}
// Never let an offline reference, or a reference from another VPN
// environment, become readable by a build with a different network grant.
pub fn contextual_owner(owner: String, context: Option<&str>) -> Result<String> {
    ensure!(id(&owner), "invalid database owner");
    if let Some(key) = context {
        ensure!(id(key), "invalid database context");
        Ok(digest(format!("postgres-network-v1/{owner}/{key}")))
    } else {
        Ok(owner)
    }
}
pub fn list(db: &Connection, owner: &str) -> Result<Vec<serde_json::Value>> {
    ensure!(id(owner), "invalid database owner");
    let mut q=db.prepare("SELECT name,revision,expires,length(data) FROM pg_snapshots WHERE owner=? AND expires>? ORDER BY name")?;
    let rows=q.query_map(params![owner,now()],|r|Ok(serde_json::json!({"name":r.get::<_,String>(0)?,"revision":r.get::<_,String>(1)?,"expiresAt":r.get::<_,u64>(2)?,"bytes":r.get::<_,usize>(3)?})))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
impl Session {
    pub fn open(db: &Connection, b: &Build) -> Result<Option<Self>> {
        let Some(choice) = b.database.as_ref() else {
            return Ok(None);
        };
        choice.validate()?;
        let owner = owner(
            &b.scope,
            &b.lane.as_ref().context("missing database owner")?.principal,
        )?;
        Self::load(
            db,
            contextual_owner(owner, b.database_context.as_deref())?,
            choice,
        )
        .map(Some)
    }
    fn load(db: &Connection, owner: String, c: &Choice) -> Result<Self> {
        purge(db)?;
        let mut receipt = Receipt {
            prepare_only: c.prepare_only,
            mode: c.mode.clone(),
            name: c.name.clone(),
            source_revision: None,
            saved_revision: None,
            expires_at: None,
        };
        let mut bytes = Vec::new();
        if let Some(name) = &c.name {
            let row = db
                .query_row(
                    "SELECT revision,checksum,data FROM pg_snapshots WHERE owner=? AND name=?",
                    params![owner, name],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Vec<u8>>(2)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((revision, checksum, data)) = row {
                ensure!(
                    data.len() <= LIMIT && digest(&data) == checksum,
                    "invalid PostgreSQL checkpoint"
                );
                receipt.source_revision = Some(revision);
                bytes = data;
            } else {
                ensure!(
                    c.mode != Mode::Template,
                    "PostgreSQL template missing or expired"
                );
                let (mine, total): (usize, usize) = db.query_row(
                    "SELECT count(*) FILTER(WHERE owner=?),count(*) FROM pg_snapshots",
                    [&owner],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                ensure!(mine < 8 && total < 128, "saved database limit reached");
            }
            ensure!(
                c.revision
                    .as_ref()
                    .is_none_or(|v| v == receipt.source_revision.as_deref().unwrap_or("new")),
                "stale PostgreSQL revision"
            );
        }
        Ok(Self {
            owner,
            receipt,
            bytes,
            ttl: c.ttl_ms.unwrap_or(86400000).div_ceil(1000),
        })
    }

    pub async fn restore(&mut self, pg: &str, b: &Build, root: &std::path::Path) -> Result<()> {
        if !self.bytes.is_empty() {
            Self::import(pg, &self.bytes, false).await?;
            self.bytes = Vec::new();
        }
        if let Some(path) = &b.database.as_ref().unwrap().seed_path {
            let file = b
                .files
                .iter()
                .find(|f| f.path == *path)
                .context("seed file missing from workspace snapshot")?;
            let data = tokio::fs::read(root.join(path)).await?;
            ensure!(
                !data.is_empty() && digest(&data) == file.sha,
                "seed file empty or changed"
            );
            let sql = path.ends_with(".sql");
            ensure!(
                sql || self.receipt.source_revision.is_none(),
                "restore a dump into a new database name"
            );
            Self::import(pg, &data, sql).await?;
        }
        Ok(())
    }

    async fn import(pg: &str, data: &[u8], sql: bool) -> Result<()> {
        let mut command = Command::new("docker");
        command.args(["exec", "-i", "--user", "postgres", pg]);
        if sql {
            command.args([
                "psql",
                "-X",
                "-q",
                "-U",
                "dt",
                "-d",
                "dt",
                "--set=ON_ERROR_STOP=1",
                "--single-transaction",
                "-f",
                "-",
            ]);
        } else {
            ensure!(
                data.starts_with(b"PGDMP"),
                "expected a custom-format pg_dump archive"
            );
            command.args([
                "pg_restore",
                "-U",
                "dt",
                "-d",
                "dt",
                "--no-owner",
                "--no-privileges",
                "--exit-on-error",
                "--single-transaction",
            ]);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let sent = child.stdin.take().unwrap().write_all(data).await;
        ensure!(
            child.wait().await?.success() && sent.is_ok(),
            "PostgreSQL import failed, check the seed file and image version"
        );
        Ok(())
    }

    pub async fn capture(&mut self, pg: &str, run: &str) -> Result<()> {
        let mut child = Command::new("docker")
            .args([
                "exec",
                "--user",
                "postgres",
                pg,
                "pg_dump",
                "-U",
                "dt",
                "-d",
                "dt",
                "-Fc",
                "--no-owner",
                "--no-privileges",
            ])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let mut data = Vec::new();
        child
            .stdout
            .take()
            .unwrap()
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut data)
            .await?;
        ensure!(data.len() <= LIMIT, "PostgreSQL checkpoint exceeds 32 MiB");
        ensure!(
            child.wait().await?.success() && data.starts_with(b"PGDMP"),
            "PostgreSQL checkpoint failed"
        );
        self.bytes = data;
        self.receipt.saved_revision = Some(run.to_owned());
        self.receipt.expires_at = Some(now() + self.ttl);
        Ok(())
    }

    // Called in the same transaction as the terminal worker receipt.
    pub fn commit(&self, db: &Connection) -> Result<()> {
        let r = &self.receipt;
        let Some(revision) = &r.saved_revision else {
            return Ok(());
        };
        ensure!(
            r.mode == Mode::Persistent && !self.bytes.is_empty(),
            "invalid checkpoint"
        );
        let changed = db.execute(
            "INSERT INTO pg_snapshots(owner,name,revision,expires,checksum,data)
          SELECT ?1,?2,?3,?4,?5,?6 WHERE (SELECT count(*) FROM pg_snapshots)<128
          OR EXISTS(SELECT 1 FROM pg_snapshots WHERE owner=?1 AND name=?2)
          ON CONFLICT(owner,name) DO UPDATE SET revision=excluded.revision,expires=excluded.expires,
          checksum=excluded.checksum,data=excluded.data WHERE pg_snapshots.revision=?7",
            params![
                self.owner,
                r.name,
                revision,
                r.expires_at,
                digest(&self.bytes),
                self.bytes,
                r.source_revision
            ],
        )?;
        ensure!(
            changed == 1,
            "database changed or worker checkpoint capacity reached"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Status, journal::Journal, nonce};
    use serde_json::json;

    fn choice(mode: &str) -> Choice {
        serde_json::from_value(json!({"mode":mode,"name":"seed"})).unwrap()
    }
    fn staged(owner: &str, run: &str) -> Session {
        Session {
            owner: owner.to_owned(),
            ttl: 60,
            bytes: b"PGDMPtest".to_vec(),
            receipt: Receipt {
                mode: Mode::Persistent,
                name: Some("seed".into()),
                prepare_only: true,
                source_revision: None,
                saved_revision: Some(run.into()),
                expires_at: Some(now() + 60),
            },
        }
    }
    #[test]
    fn network_databases_never_reuse_offline_or_other_environment_references() {
        let original = owner(&nonce(), &nonce()).unwrap();
        let dev = digest("lab-executor/dev");
        let qa = digest("lab-executor/qa");
        let key = contextual_owner(original.clone(), Some(&dev)).unwrap();
        assert_eq!(original, contextual_owner(original.clone(), None).unwrap());
        assert_ne!(key, original);
        assert_ne!(key, contextual_owner(original.clone(), Some(&qa)).unwrap());
        assert_eq!(key, contextual_owner(original, Some(&dev)).unwrap());
    }
    #[test]
    fn cancelled_and_unsuccessful_runs_never_publish() {
        let home = tempfile::tempdir().unwrap();
        let db = Journal::open(home.path()).unwrap();
        let scope = nonce();
        let owner = owner(&scope, &nonce()).unwrap();
        for generation in 1..=3 {
            let run = nonce();
            let mut s = Status {
                state: "queued".into(),
                scope: scope.clone(),
                manifest: nonce(),
                ..Default::default()
            };
            db.accept(&run, &s, now() + 60, generation).unwrap();
            if generation == 1 {
                db.cancel(&run).unwrap()
            }
            s.state = "finished".into();
            s.code = Some(if generation == 2 { 1 } else { 0 });
            db.publish(&run, &s, Some(&staged(&owner, &run))).unwrap();
            let metadata = db.get(&run).unwrap().unwrap().postgres.unwrap();
            assert_eq!(metadata.saved_revision.is_some(), generation == 3);
            assert_eq!(
                db.databases(&owner).unwrap().len(),
                usize::from(generation == 3)
            );
        }
        drop(db);
        let db = Journal::open(home.path()).unwrap();
        assert_eq!(db.databases(&owner).unwrap().len(), 1);
    }
    #[test]
    fn snapshots_are_owned_pinned_and_expiring() {
        let db = Connection::open_in_memory().unwrap();
        schema(&db).unwrap();
        let key = owner(&nonce(), &nonce()).unwrap();
        let rev = nonce();
        staged(&key, &rev).commit(&db).unwrap();
        assert!(staged(&key, &nonce()).commit(&db).is_err());
        let mut c = choice("template");
        assert!(Session::load(&db, nonce(), &c).is_err());
        c.revision = Some(nonce());
        assert!(Session::load(&db, key.clone(), &c).is_err());
        c.revision = Some(rev);
        let mut copy = Session::load(&db, key.clone(), &c).unwrap();
        copy.bytes.clear();
        copy.commit(&db).unwrap();
        assert_eq!(
            Session::load(&db, key.clone(), &c).unwrap().bytes,
            b"PGDMPtest"
        );
        db.execute("UPDATE pg_snapshots SET expires=0", []).unwrap();
        assert!(Session::load(&db, key.clone(), &c).is_err());
        assert!(list(&db, &key).unwrap().is_empty());
    }
    #[test]
    fn invalid_inputs_never_reach_docker() {
        for value in [
            json!({"mode":"fresh","name":"seed"}),
            json!({"mode":"fresh","prepare_only":true}),
            json!({"mode":"template","name":"seed","ttl_ms":60000}),
            json!({"mode":"persistent","name":"../dir"}),
            json!({"mode":"persistent","name":"x","seed_path":"../seed.sql"}),
            json!({"mode":"fresh","image":"external"}),
        ] {
            if let Ok(c) = serde_json::from_value::<Choice>(value) {
                assert!(c.validate().is_err())
            }
        }
    }
}
