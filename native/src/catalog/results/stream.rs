//! A retained tool result is usually an object with a large "rows" array.
//! Keep the input buffer and one decoded row at a time for transforms. The
//! parent metadata is still available for the source coverage calculation.
use super::{Query, compatibility};
use anyhow::Result;
use serde::{
    Deserialize, Deserializer,
    de::{SeqAccess, Visitor},
};
use serde_json::{Value, value::RawValue};
use std::fmt;

#[derive(Deserialize)]
struct Body<'a> {
    #[serde(borrow)]
    rows: Option<&'a RawValue>,
    // The full coverage check for a linked view compares its row lengths.
    // Keep that case on the regular reader.
    #[serde(borrow)]
    view: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Record<'a> {
    kind: String,
    #[serde(borrow)]
    rows: Option<&'a RawValue>,
    #[serde(borrow)]
    data: Option<&'a RawValue>,
}
impl Query {
    pub(super) fn split<'a>(&self, buf: &'a [u8]) -> Option<(Vec<u8>, &'a str)> {
        if !self.transform() || !(self.path.is_empty() || self.path == "/rows") {
            return None;
        }
        let stored: Record = serde_json::from_slice(buf).ok()?;
        let rows = if stored.kind == "view" {
            let data = stored.data?.get();
            if !data.starts_with('{') {
                return None;
            }
            let body: Body = serde_json::from_str(data).ok()?;
            if body.view.is_some() {
                return None;
            }
            body.rows?
        } else {
            stored.rows?
        }
        .get();
        if !rows.starts_with('[') {
            return None;
        }
        // RawValue is a borrowed substring of the same input buffer.
        let start = (rows.as_ptr() as usize).checked_sub(buf.as_ptr() as usize)?;
        let end = start.checked_add(rows.len())?;
        let small = [buf.get(..start)?, b"[]", buf.get(end..)?].concat();
        Some((small, rows))
    }
}
pub(super) enum Rows<'a> {
    Slice(&'a [Value]),
    Raw(&'a str),
}
impl Rows<'_> {
    pub fn each(self, apply: impl FnMut(&Value) -> Result<()>) -> Result<()> {
        match self {
            Self::Slice(rows) => rows.iter().try_for_each(apply),
            Self::Raw(bytes) => {
                struct Scan<'a, F> {
                    apply: F,
                    stopped: &'a mut Option<anyhow::Error>,
                }
                impl<'de, F: FnMut(&Value) -> Result<()>> Visitor<'de> for Scan<'_, F> {
                    type Value = ();
                    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                        f.write_str("retained rows")
                    }
                    fn visit_seq<A: SeqAccess<'de>>(
                        mut self,
                        mut seq: A,
                    ) -> std::result::Result<(), A::Error> {
                        while let Some(row) = seq.next_element::<Value>()? {
                            if let Err(e) = (self.apply)(&row) {
                                *self.stopped = Some(e);
                                return Err(serde::de::Error::custom("row processing stopped"));
                            }
                        }
                        Ok(())
                    }
                }
                let mut stopped = None;
                let scan = Scan {
                    apply,
                    stopped: &mut stopped,
                };
                serde_json::Deserializer::from_str(bytes)
                    .deserialize_seq(scan)
                    .map_err(|_| stopped.unwrap_or_else(compatibility))
            }
        }
    }
}
