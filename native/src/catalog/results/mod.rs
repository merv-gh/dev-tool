//! Read an immutable result under the verified adapter scope. The caller
//! supplies an ID, never a path. Root pages of saveTool records need just
//! the header and a bounded range, regardless of report size.
mod coverage;
mod operations;
mod page;
mod stream;

use super::{Fault, fail};
use crate::digest;
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use tokio_util::sync::CancellationToken;

fn invalid(message: impl Into<String>) -> anyhow::Error {
    Fault {
        code: "DT_CONTEXT_ARGUMENT",
        message: message.into(),
    }
    .into()
}
fn missing() -> anyhow::Error {
    fail(
        "DT_NOT_FOUND",
        "Retained tool response is unavailable or expired in this story",
    )
}
fn compatibility() -> anyhow::Error {
    fail(
        "DT_RESULT_COMPAT",
        "This retained value requires the compatibility reader",
    )
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Query {
    id: String,
    path: String,
    all: bool,
    cursor: String,
    max_bytes: usize,
    fields: Option<Vec<String>>,
    aggregate: Option<String>,
    field: Option<String>,
    #[serde(rename = "where")]
    filter: Option<Value>,
    public_url: String,
    // These are populated only by the authenticated registry.
    webui_user: Option<String>,
}

impl Query {
    fn transform(&self) -> bool {
        self.fields.is_some() || self.filter.is_some() || self.aggregate.is_some()
    }
    fn check(&self) -> Result<()> {
        if self.transform() && !self.cursor.is_empty() {
            return Err(invalid(
                "Projection/aggregation reads all retained rows; omit cursor",
            ));
        }
        if self.fields.is_some() && self.aggregate.is_some() {
            return Err(invalid("Choose fields or aggregate, not both"));
        }
        if self.field.is_some() && self.aggregate.is_none() {
            return Err(invalid("field requires aggregate"));
        }
        if self.path.encode_utf16().count() > 2000
            || !self.path.is_empty() && !self.path.starts_with('/')
        {
            return Err(invalid(
                "path must be an RFC 6901 JSON pointer, such as /rows/0",
            ));
        }
        if !(128..=8192).contains(&self.max_bytes) {
            return Err(invalid("Invalid max_bytes"));
        }
        Ok(())
    }
    fn check_owner(&self, record: &Value, id: &str, scope: &str) -> Result<()> {
        let owner = &record["owner"];
        let key = owner["scopeKey"]
            .as_str()
            .or_else(|| (owner["multiUser"] != true).then_some("legacy"));
        if record["id"] != id
            || key != Some(scope)
            || owner["webui"]["user"].as_str() != self.webui_user.as_deref()
        {
            return Err(missing());
        }
        Ok(())
    }
    fn file(root: &Path, id: &str) -> Result<File> {
        if !(8..=200).contains(&id.len())
            || !id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        {
            return Err(missing());
        }
        let dir = root.join("results");
        let path = dir.join(format!("{id}.json"));
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir())
            || !path.symlink_metadata().is_ok_and(|m| m.is_file())
        {
            return Err(missing());
        }
        let mut opts = OpenOptions::new();
        opts.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            opts.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
        }
        let file = opts.open(path).map_err(|_| missing())?;
        if !file.metadata()?.is_file() {
            return Err(missing());
        }
        Ok(file)
    }
    // A view/row record can have arbitrary metadata preceding its body.
    // Only the fixed, length-checked tool response format has a fast path.
    fn header(&self, file: &mut File, scope: &str) -> Result<Option<(u64, usize)>> {
        let mut head = [0; 8192];
        let size = file.metadata()?.len();
        let data = &mut head[..size.min(8192) as usize];
        file.read_exact(data).map_err(|_| missing())?;
        let delim = br#","data":"#;
        let Some(i) = data.windows(delim.len()).position(|s| s == delim) else {
            return Ok(None);
        };
        data[i] = b'}';
        let Ok(meta) = serde_json::from_slice::<Value>(&data[..=i]) else {
            return Ok(None);
        };
        if meta["toolResponse"] != true {
            return Ok(None);
        }
        self.check_owner(&meta, &self.id, scope)?;
        let offset = (i + delim.len()) as u64;
        let total = meta["bodyBytes"]
            .as_u64()
            .filter(|n| *n <= 20_000_000)
            .ok_or_else(missing)?;
        if size != offset + total + 1 {
            return Err(missing());
        }
        file.seek(SeekFrom::End(-1))?;
        let mut end = [0];
        file.read_exact(&mut end)?;
        if end != *b"}" {
            return Err(missing());
        }
        Ok(Some((offset, total as usize)))
    }

    fn buffer(mut file: File) -> Result<Vec<u8>> {
        let len = file.metadata()?.len();
        // Keep unusually large old view formats on their original reader.
        if len > 20_010_000 {
            return Err(compatibility());
        }
        file.rewind()?;
        let mut buf = vec![0; len as usize];
        file.read_exact(&mut buf).map_err(|_| missing())?;
        Ok(buf)
    }

    fn parse(&self, buf: &[u8], scope: &str, id: &str) -> Result<Value> {
        // Bound tree expansion for densely nested arrays of tiny values.
        if buf
            .iter()
            .filter(|b| matches!(b, b',' | b'{' | b'['))
            .take(750_001)
            .count()
            > 750_000
        {
            return Err(compatibility());
        }
        let record: Value = serde_json::from_slice(buf).map_err(|e| {
            // JSON.stringify may encode lone UTF-16 surrogates, which are
            // not Rust strings. The legacy reader handles those losslessly.
            if e.to_string().contains("recursion limit")
                || buf.windows(3).any(|s| s == br"\ud" || s == br"\uD")
            {
                compatibility()
            } else {
                missing()
            }
        })?;
        self.check_owner(&record, id, scope)?;
        Ok(record)
    }

    pub(super) fn read(&self, root: &Path, scope: &str, stop: CancellationToken) -> Result<Value> {
        self.check()?;
        let mut file = Self::file(root, &self.id)?;
        let tool = self.header(&mut file, scope)?;
        if let Some((start, total)) = tool
            && self.path.is_empty()
            && !self.all
            && !self.transform()
        {
            let mut answer = self.base("show", "");
            self.page(
                total,
                |from, n| {
                    file.seek(SeekFrom::Start(start + from as u64))?;
                    let mut out = vec![0; n];
                    file.read_exact(&mut out)
                        .map_err(|_| invalid("Retained response is incomplete"))?;
                    Ok(out)
                },
                &mut answer,
            )?;
            return Ok(answer);
        }
        let bytes = Self::buffer(file)?;
        let split = self.split(&bytes);
        let mut record = self.parse(
            split.as_ref().map_or(&bytes, |(small, _)| small),
            scope,
            &self.id,
        )?;
        if record["toolResponse"] == true && tool.is_none() {
            return Err(missing());
        }
        let kind = match record["kind"].as_str() {
            Some("view") => "show",
            Some("map") => "map",
            Some("map-preview") => "map-preview",
            Some("logs" | "trace") => "logs",
            Some("pr") => "pr",
            _ => "view",
        };
        let backing = if kind == "show" {
            record.get_mut("data").ok_or_else(missing)?.take()
        } else {
            let mut obj = json!({});
            for k in ["rows", "total", "truncated"] {
                if let Some(v) = record.get_mut(k) {
                    obj[k] = v.take()
                }
            }
            obj
        };
        ensure!(!stop.is_cancelled(), "cancelled");
        let (path, value) = self.select(&backing)?;
        let mut out = self.base(kind, path);
        if path != self.path && !self.path.is_empty() {
            out["normalizedFrom"] = json!(self.path)
        }
        let mut row_count = None;
        if self.transform() {
            let rows=match split {
                Some((_,raw))=>stream::Rows::Raw(raw),
                None=>stream::Rows::Slice(value.as_array().ok_or_else(||invalid("Projection/aggregation requires an array; choose its JSON pointer with path"))?),
            };
            let n = self.rows(rows, &mut out, &stop)?;
            if path == "/rows" {
                row_count = Some(n)
            }
        }
        out["sourceCoverage"] = self.coverage(&backing, root, scope, &stop, row_count)?;
        out["sourceComplete"] = json!(false);
        if self.transform() {
            return Ok(out);
        }
        if self.all {
            if !self.cursor.is_empty() {
                return Err(invalid(
                    "Use all=true without cursor to read the whole selected value",
                ));
            }
            out["value"] = if path.is_empty() {
                backing
            } else {
                value.into_owned()
            };
            out["complete"] = json!(true);
            out["retainedComplete"] = json!(true);
            out["completeScope"] = json!("retained-value");
        } else {
            let bytes = page::stringify(&value)?;
            self.page(bytes.len(), |i, n| Ok(bytes[i..i + n].to_vec()), &mut out)?;
        }
        Ok(out)
    }
    fn base(&self, kind: &str, path: &str) -> Value {
        json!({"id":self.id,"path":path,"sourceView":format!("{}/{kind}/{}",self.public_url,self.id)})
    }
    fn select<'a>(&'a self, root: &'a Value) -> Result<(&'a str, Cow<'a, Value>)> {
        let mut path = self.path.as_str();
        if self.transform() && path.is_empty() && root["rows"].is_array() {
            path = "/rows"
        }
        if path.is_empty() {
            return Ok((path, Cow::Borrowed(root)));
        }
        let mut node = root;
        let mut keys = path[1..].split('/').peekable();
        while let Some(raw) = keys.next() {
            if raw
                .match_indices('~')
                .any(|(i, _)| !matches!(raw.as_bytes().get(i + 1), Some(b'0' | b'1')))
            {
                return Err(invalid("Invalid JSON pointer escape"));
            }
            let key = raw.replace("~1", "/").replace("~0", "~");
            // Arrays own a length property in the existing JS pointer contract.
            if let Some(items) = node.as_array()
                && key == "length"
                && keys.peek().is_none()
            {
                return Ok((path, Cow::Owned(json!(items.len()))));
            }
            let next = field(node, &key);
            if node.is_array()
                && keys.peek().is_none()
                && next.is_none()
                && (self
                    .fields
                    .as_deref()
                    .is_some_and(|f| f.len() == 1 && f[0] == key)
                    || self.aggregate.is_some() && self.field.as_ref() == Some(&key))
            {
                return Ok((path.rsplit_once('/').unwrap().0, Cow::Borrowed(node)));
            }
            let detail = matches!(
                key.as_str(),
                "sourceCoverage" | "sourceView" | "sourceComplete"
            );
            node = next.ok_or_else(|| invalid(if detail {
                "That field is not stored here. Full reads and aggregates return sourceCoverage.provenComplete and sourceView as response metadata; use those returned fields directly, not path/fields into stored rows."
            }else{
                "JSON pointer does not exist in the retained response; use path=/rows with fields=[\"column\"] for an array column, or aggregate and field for arithmetic"
            }))?;
        }
        Ok((path, Cow::Borrowed(node)))
    }
}
fn field<'a>(row: &'a Value, key: &str) -> Option<&'a Value> {
    if let Some(list) = row.as_array() {
        let index = key.parse::<usize>().ok()?;
        if key != index.to_string() {
            return None;
        }
        return list.get(index);
    }
    row.get(key)
}

#[cfg(test)]
mod tests;
