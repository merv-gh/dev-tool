//! An ordered bundle of report bytes. Verify each part before persisting it
//! and the entire framed bundle before parsing or returning any reports.
use crate::{digest, id};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub const PART: usize = 256 * 1024;
const MAX_FILES: usize = 2000;
const MAX_DATA: usize = 8 << 20;
const MAX_BUNDLE: usize = MAX_DATA + MAX_FILES * 4;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Artifact {
    pub sha256: String,
    pub bytes: usize,
    pub parts: Vec<String>,
}

impl Artifact {
    pub fn pack(reports: &[String]) -> Result<(Self, Vec<u8>)> {
        ensure!(reports.len() <= MAX_FILES, "report count exceeds limit");
        let mut bytes = Vec::new();
        for r in reports {
            ensure!(
                r.len() <= MAX_DATA && bytes.len() + r.len() + 4 <= MAX_BUNDLE,
                "report quota exceeded"
            );
            bytes.extend_from_slice(&(r.len() as u32).to_be_bytes());
            bytes.extend_from_slice(r.as_bytes());
        }
        ensure!(
            bytes.len() - 4 * reports.len() <= MAX_DATA,
            "report quota exceeded"
        );
        let meta = Self {
            sha256: digest(&bytes),
            bytes: bytes.len(),
            parts: bytes.chunks(PART).map(digest).collect(),
        };
        Ok((meta, bytes))
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            id(&self.sha256)
                && self.bytes <= MAX_BUNDLE
                && self.parts.len() == self.bytes.div_ceil(PART)
                && self.parts.iter().all(|sha| id(sha)),
            "invalid report manifest"
        );
        Ok(())
    }
    pub fn length(&self, n: usize) -> Result<usize> {
        self.validate()?;
        ensure!(n < self.parts.len(), "invalid report part");
        Ok((self.bytes - n * PART).min(PART))
    }
    pub fn verify(&self, n: usize, part: &[u8]) -> Result<()> {
        ensure!(
            part.len() == self.length(n)? && digest(part) == self.parts[n],
            "report part integrity failure"
        );
        Ok(())
    }
    pub fn unpack(&self, data: &[u8]) -> Result<Vec<String>> {
        self.validate()?;
        ensure!(
            data.len() == self.bytes && digest(data) == self.sha256,
            "report bundle integrity failure"
        );
        let mut input = data;
        let mut out = Vec::new();
        while !input.is_empty() {
            ensure!(
                input.len() >= 4 && out.len() < MAX_FILES,
                "invalid report framing"
            );
            let size = u32::from_be_bytes(input[..4].try_into()?) as usize;
            input = &input[4..];
            ensure!(size <= input.len(), "truncated report");
            out.push(std::str::from_utf8(&input[..size])?.to_owned());
            input = &input[size..];
        }
        ensure!(
            data.len() - out.len() * 4 <= MAX_DATA,
            "report quota exceeded"
        );
        Ok(out)
    }
}

// Both hosts use the same chunk format. Run IDs and manifests are authorized
// by the owning journal before the worker or laptop can return a part.
pub(crate) fn schema(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE report_parts(
        run TEXT NOT NULL, sha TEXT NOT NULL, part INTEGER NOT NULL,
        data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND 262144),
        PRIMARY KEY(run,sha,part)) STRICT;",
    )?;
    Ok(())
}
pub(crate) fn put(
    db: &Connection,
    run: &str,
    meta: &Artifact,
    n: usize,
    part: &[u8],
) -> Result<()> {
    meta.verify(n, part)?;
    db.execute(
        "INSERT INTO report_parts(run,sha,part,data) VALUES(?,?,?,?)
        ON CONFLICT(run,sha,part) DO UPDATE SET data=excluded.data",
        params![run, meta.sha256, n, part],
    )?;
    Ok(())
}
pub(crate) fn get(
    db: &Connection,
    run: &str,
    meta: &Artifact,
    n: usize,
) -> Result<Option<Vec<u8>>> {
    let data: Option<Vec<u8>> = db
        .query_row(
            "SELECT data FROM report_parts WHERE run=? AND sha=? AND part=?",
            params![run, meta.sha256, n],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(b) = &data {
        meta.verify(n, b)?;
    }
    Ok(data)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verify_before_decoding() {
        let reports = vec!["x".repeat(PART - 5), "∂中".repeat(90000), String::new()];
        let (meta, data) = Artifact::pack(&reports).unwrap();
        assert_eq!(meta.parts.len(), 4);
        assert_eq!(meta.unpack(&data).unwrap(), reports);
        assert!(meta.verify(0, &data[1..PART + 1]).is_err());
        assert!(meta.verify(99, &[]).is_err());
        assert!(meta.unpack(&data[1..]).is_err());
        let mut bad = meta;
        bad.bytes = usize::MAX;
        assert!(bad.validate().is_err());
        let (empty, data) = Artifact::pack(&[]).unwrap();
        assert!(empty.unpack(&data).unwrap().is_empty());
        assert!(Artifact::pack(&vec!["".into(); 2001]).is_err());
    }
}
