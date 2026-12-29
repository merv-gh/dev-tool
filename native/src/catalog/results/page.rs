use super::{Query, digest, invalid};
use anyhow::Result;
use base64::{
    Engine,
    engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD},
};
use serde::Serialize;
use serde_json::{
    Value, json,
    ser::{Formatter, Serializer},
};
use std::io::{self, Write};

// When a pointer selects a nested value, JSON.stringify defines the byte
// offsets. Keep insertion order and ECMAScript number/exponent spelling.
struct Ecma;
impl Formatter for Ecma {
    fn write_f64<W: Write + ?Sized>(&mut self, w: &mut W, value: f64) -> io::Result<()> {
        w.write_all(ryu_js::Buffer::new().format_finite(value).as_bytes())
    }
    fn write_u64<W: Write + ?Sized>(&mut self, w: &mut W, value: u64) -> io::Result<()> {
        self.write_f64(w, value as f64)
    }
    fn write_i64<W: Write + ?Sized>(&mut self, w: &mut W, value: i64) -> io::Result<()> {
        self.write_f64(w, value as f64)
    }
}
pub(super) fn stringify(v: &Value) -> Result<Vec<u8>> {
    let mut buffer = Vec::new();
    v.serialize(&mut Serializer::with_formatter(&mut buffer, Ecma))?;
    Ok(buffer)
}

impl Query {
    fn offset(&self, hash: &str, total: usize) -> Result<usize> {
        if self.cursor.is_empty() {
            return Ok(0);
        }
        let error = || invalid("Cursor does not belong to this result/path");
        if self.cursor.len() > 1024 {
            return Err(error());
        }
        let bytes = URL_SAFE_NO_PAD
            .decode(&self.cursor)
            .or_else(|_| URL_SAFE.decode(&self.cursor))
            .map_err(|_| error())?;
        let cursor: Value = serde_json::from_slice(&bytes).map_err(|_| error())?;
        if cursor["hash"] != hash {
            return Err(error());
        }
        let start = cursor["offset"]
            .as_u64()
            .filter(|n| *n <= total as u64)
            .ok_or_else(error)?;
        Ok(start as usize)
    }

    pub(super) fn page(
        &self,
        total: usize,
        load: impl FnOnce(usize, usize) -> Result<Vec<u8>>,
        out: &mut Value,
    ) -> Result<()> {
        let hash = digest(format!("{}\0{}", self.id, self.path));
        let offset = self.offset(&hash, total)?;
        let chunk = load(offset, (total - offset).min(self.max_bytes + 4))?;
        let continuation = |b: &u8| b & 0xc0 == 0x80;
        if chunk.first().is_some_and(continuation) {
            return Err(invalid("Cursor starts inside a UTF-8 character"));
        }
        let mut end = chunk.len().min(self.max_bytes);
        while end > 0 && chunk.get(end).is_some_and(continuation) {
            end -= 1
        }
        let text = std::str::from_utf8(&chunk[..end])
            .map_err(|_| invalid("Retained response is incomplete"))?;
        let next = offset + end;
        let cursor = (next < total)
            .then(|| URL_SAFE_NO_PAD.encode(json!({"hash":hash,"offset":next}).to_string()));
        out["encoding"] = json!("json/utf8");
        out["completeScope"] = json!("retained-json-bytes");
        out["text"] = json!(text);
        out["startByte"] = json!(offset);
        out["totalBytes"] = json!(total);
        out["complete"] = json!(next == total);
        out["nextCursor"] = json!(cursor);
        Ok(())
    }
}
