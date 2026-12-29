//! Read a single snapshot of the existing v1 SQLite catalog. Only the Node
//! publisher writes these files. Page tokens remain interchangeable.
use super::{Args, Fault, Terms, fail};
use crate::digest;
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params_from_iter, types::Value as Sql};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

const MAX_BYTES: usize = 2 << 20;
const VISIBLE: &str = "o.start<=? AND (o.stop IS NULL OR o.stop>?)";

#[derive(Serialize, Deserialize)]
struct Cursor {
    generation: String,
    query: String,
    rank: u8,
    id: i64,
}

impl Cursor {
    fn decode(encoded: &str, hash: &str) -> Result<Self> {
        let cur: Option<Self> = (encoded.len() <= 2048)
            .then(|| URL_SAFE_NO_PAD.decode(encoded.trim_end_matches('=')).ok())
            .flatten()
            .and_then(|b| serde_json::from_slice(&b).ok());
        cur.filter(|c| {
            c.query == hash && c.rank <= 1 && c.id.unsigned_abs() <= 9_007_199_254_740_991
        })
        .ok_or_else(|| {
            fail(
                "DT_ARGUMENT_INVALID",
                "Cursor does not belong to this search",
            )
        })
    }
}

struct Generation {
    id: i64,
    revision: String,
    at: String,
    count: i64,
    edges: i64,
}

fn generation(db: &Connection, revision: Option<&str>) -> Result<Option<Generation>> {
    let g=db.query_row("SELECT id,revision,at,count,edges FROM generations WHERE ?1 IS NULL OR revision=?1 ORDER BY id DESC LIMIT 1",[revision],
        |r|Ok(Generation{id:r.get(0)?,revision:r.get(1)?,at:r.get(2)?,count:r.get(3)?,edges:r.get(4)?})).optional()?;
    if g.is_none() && revision.is_some() {
        return Err(fail(
            "DT_CATALOG_GENERATION",
            "Catalog generation is unavailable; reopen the current search",
        ));
    }
    Ok(g)
}

struct Page {
    limit: usize,
    bytes: usize,
    results: Vec<Value>,
    more: bool,
    last: Cursor,
}

impl Page {
    fn collect(
        &mut self,
        db: &Connection,
        sql: &str,
        args: Vec<Sql>,
        rank: u8,
        edges: bool,
    ) -> Result<()> {
        let mut stmt = db.prepare(sql)?;
        let mut rows = stmt.query(params_from_iter(args))?;
        while let Some(row) = rows.next()? {
            let item = if edges {
                serde_json::from_str(&row.get::<_, String>(1)?)?
            } else {
                let b = row.get::<_, Vec<u8>>(1)?;
                json!({"line":String::from_utf8_lossy(&b)})
            };
            let size = serde_json::to_vec(&item)?.len();
            if size > MAX_BYTES {
                return Err(fail(
                    "DT_RESULT_TOO_LARGE",
                    "Catalog record exceeds the result budget; inspect its source directly",
                ));
            }
            if self.results.len() >= self.limit || self.bytes + size > MAX_BYTES {
                self.more = true;
                break;
            }
            self.results.push(item);
            self.bytes += size;
            self.last.rank = rank;
            self.last.id = row.get(0)?;
        }
        Ok(())
    }
}

pub(super) fn page(
    file: &Path,
    a: &Args,
    terms: &Terms,
    usage: bool,
    cancel: CancellationToken,
) -> Result<Option<Value>> {
    if !file.try_exists()? {
        return Ok(None);
    }
    ensure!(
        !file.symlink_metadata()?.is_symlink() && file.is_file(),
        "Invalid catalog file"
    );
    let mut db = Connection::open_with_flags(
        file,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_secs(2))?;
    db.progress_handler(2000, Some(move || cancel.is_cancelled()));
    db.execute_batch("PRAGMA cache_size=-4096; PRAGMA temp_store=FILE; PRAGMA query_only=ON;")?;
    let db = db.transaction()?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 0 {
        return Ok(None);
    }
    if version != 1 {
        return Err(fail(
            "DT_CATALOG_INDEX",
            "Catalog schema is newer than this build",
        ));
    }
    let hash = digest(serde_json::to_vec(&(
        &a.env,
        &a.q,
        &a.object,
        &a.direction,
    ))?);
    let cursor = if a.cursor.is_empty() {
        None
    } else {
        Some(Cursor::decode(&a.cursor, &hash)?)
    };
    if let Some(c) = &cursor
        && !a.generation.is_empty()
        && c.generation != a.generation
    {
        return Err(Fault::index("Cursor and generation differ").into());
    }
    let revision = if a.generation.is_empty() {
        cursor.as_ref().map(|c| c.generation.as_str())
    } else {
        Some(a.generation.as_str())
    };
    let Some(g) = generation(&db, revision)? else {
        return Ok(None);
    };
    let start = cursor.as_ref().map_or(0, |c| c.rank);
    let after = cursor.as_ref().map_or(0, |c| c.id);
    let mut page = Page {
        limit: a.limit as usize,
        bytes: 0,
        results: Vec::new(),
        more: false,
        last: Cursor {
            generation: g.revision.clone(),
            query: hash,
            rank: start,
            id: after,
        },
    };
    if usage {
        if a.object.is_empty() || a.object.encode_utf16().count() > 1000 {
            return Err(Fault::index("Invalid usage object").into());
        }
        let object = a.object.to_lowercase();
        let name = object.rsplit(':').next().unwrap();
        let database = object
            .split_once(':')
            .map(|p| p.0)
            .filter(|s| !s.is_empty());
        let side = if a.direction == "uses" {
            "user"
        } else {
            "target"
        };
        let prefix = if name.contains('.') { "" } else { "base_" };
        let filter = if database.is_some() { "AND o.db=?" } else { "" };
        let sql = format!(
            "SELECT o.id,o.payload FROM edges o WHERE {VISIBLE} AND o.{prefix}{side}=? {filter} AND o.id>? ORDER BY o.id LIMIT ?"
        );
        let mut args = vec![g.id.into(), g.id.into(), name.to_owned().into()];
        if let Some(db) = database {
            args.push(db.to_owned().into())
        }
        args.extend([Sql::Integer(after), Sql::Integer(a.limit + 1)]);
        page.collect(&db, &sql, args, 0, true)?;
    } else {
        let fts = terms
            .words
            .iter()
            .filter(|w| w.chars().count() >= 3)
            .map(|w| format!("\"{}\"", w.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(" AND ");
        let (source, search) = if fts.is_empty() {
            ("objects o", "")
        } else {
            (
                "search JOIN objects o ON o.id=search.rowid",
                "search MATCH ? AND ",
            )
        };
        let filter = if terms.kind.is_some() {
            "AND o.kind=?"
        } else {
            ""
        };
        let matches = |column: &str| {
            if terms.words.is_empty() {
                "1".into()
            } else {
                vec![format!("instr(o.{column},?)>0"); terms.words.len()].join(" AND ")
            }
        };
        let text = matches("text");
        let main = matches("main");
        for rank in start..=1 {
            let inverse = if rank == 0 { "" } else { "NOT " };
            let sql = format!(
                "SELECT o.id,CAST(o.line AS BLOB) FROM {source} WHERE {search}{VISIBLE} {filter} AND {text} AND {inverse}({main}) AND o.id>? ORDER BY o.id LIMIT ?"
            );
            let mut args = vec![];
            if !fts.is_empty() {
                args.push(fts.clone().into());
            }
            args.extend([Sql::Integer(g.id), Sql::Integer(g.id)]);
            if let Some(kind) = &terms.kind {
                args.push(kind.clone().into());
            }
            for _ in 0..2 {
                args.extend(terms.words.iter().cloned().map(Sql::Text));
            }
            args.push(Sql::Integer(if rank == start { after } else { 0 }));
            args.push(Sql::Integer(a.limit - page.results.len() as i64 + 1));
            page.collect(&db, &sql, args, rank, false)?;
            if page.more {
                break;
            }
        }
    }
    let next = if page.more {
        Some(URL_SAFE_NO_PAD.encode(serde_json::to_vec(&page.last)?))
    } else {
        None
    };
    Ok(Some(
        json!({"protocol":"dt.catalog-page/v1","env":a.env,"generation":g.revision,
        "at":g.at,"results":page.results,"nextCursor":next,"complete":!page.more,"query":a.q,
        "objects":g.count,"usageEdges":g.edges}),
    ))
}
