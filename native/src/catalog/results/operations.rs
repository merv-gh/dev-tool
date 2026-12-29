use super::{Query, field, invalid};
use anyhow::{Result, ensure};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

fn safe(n: f64) -> bool {
    n.is_finite() && (n.fract() != 0.0 || n.abs() <= 9_007_199_254_740_991.)
}
fn name(k: &str) -> bool {
    !k.is_empty() && k.encode_utf16().count() <= 200
}
fn scalar(v: &Value) -> bool {
    v.is_null() || v.is_boolean() || v.is_string() || v.as_f64().is_some_and(safe)
}
fn same(a: &Value, b: &Value) -> bool {
    if a.is_number() && b.is_number() {
        a.as_f64() == b.as_f64()
    } else {
        a == b
    }
}
fn member<'a>(row: &'a Value, k: &str) -> Option<std::borrow::Cow<'a, Value>> {
    if k == "length"
        && let Some(a) = row.as_array()
    {
        return Some(std::borrow::Cow::Owned(json!(a.len())));
    }
    field(row, k).map(std::borrow::Cow::Borrowed)
}
fn matches(row: &Value, filter: &Map<String, Value>) -> bool {
    filter
        .iter()
        .all(|(k, v)| member(row, k).is_some_and(|x| same(&x, v)))
}
fn suggestion(filter: &Map<String, Value>) -> Option<Map<String, Value>> {
    let mut proposed = filter.clone();
    let mut changed = false;
    for value in proposed.values_mut() {
        if let Some(s) = value.as_str() {
            let s = s.trim();
            let rest = ["===", "==", "="]
                .into_iter()
                .find_map(|op| s.strip_prefix(op));
            if let Some(literal) = rest
                && let Ok(v) = serde_json::from_str(literal.trim())
                && scalar(&v)
            {
                *value = v;
                changed = true;
            }
        }
    }
    changed.then_some(proposed)
}

#[derive(Default)]
struct Stats {
    n: usize,
    sum: f64,
    min: Option<f64>,
    max: Option<f64>,
}
impl Stats {
    fn add(&mut self, row: &Value, key: &str, op: &str) -> Result<()> {
        if op != "count" {
            let number=member(row,key).and_then(|v|v.as_f64()).filter(|n|safe(*n))
                .ok_or_else(||invalid(format!("Field {key} must be a finite, safe number in every retained row; invalid row {}. Missing/null/string values are not silently skipped",self.n)))?;
            if !matches!(op, "min" | "max") {
                self.sum += number;
                if !safe(self.sum) {
                    return Err(invalid(
                        "Aggregate exceeds safe numeric precision; use code with explicit precision",
                    ));
                }
            }
            self.min = Some(self.min.map_or(number, |x| x.min(number)));
            self.max = Some(self.max.map_or(number, |x| x.max(number)));
        }
        self.n += 1;
        Ok(())
    }
    fn finish(&self, op: &str) -> Value {
        let avg = (self.n > 0).then(|| self.sum / self.n as f64);
        let mut answer =
            json!({"count":self.n,"sum":self.sum,"avg":avg,"min":self.min,"max":self.max});
        if op == "summary" {
            answer
        } else {
            answer[op].take()
        }
    }
}
impl Query {
    pub(super) fn rows(
        &self,
        rows: super::stream::Rows,
        out: &mut Value,
        stop: &CancellationToken,
    ) -> Result<usize> {
        let empty = Map::new();
        let filter = match &self.filter {
            None => &empty,
            Some(v) => v.as_object().filter(|m| m.len() <= 32).ok_or_else(|| {
                invalid("where must be an object with at most 32 equality filters")
            })?,
        };
        for (k, v) in filter {
            if !name(k) || !scalar(v) {
                return Err(invalid(
                    "where accepts nonempty top-level field names and finite safe primitive values only; values are not coerced",
                ));
            }
        }
        if let Some(fields) = &self.fields
            && (fields.is_empty()
                || fields.len() > 64
                || fields
                    .iter()
                    .enumerate()
                    .any(|(i, f)| !name(f) || fields[..i].contains(f)))
        {
            return Err(invalid("fields must be 1–64 unique nonempty field names"));
        }
        let key = self.field.as_deref().unwrap_or_default();
        if let Some(op) = self.aggregate.as_deref() {
            if !matches!(op, "count" | "sum" | "avg" | "min" | "max" | "summary") {
                return Err(invalid(
                    "aggregate must be count, sum, avg, min, max or summary",
                ));
            }
            if op == "count" && self.field.is_some() {
                return Err(invalid("count counts rows; omit field"));
            }
            if op != "count" && !name(key) {
                return Err(invalid("A numeric aggregate requires the exact field name"));
            }
        }
        let mut stats = Stats::default();
        let mut selected = vec![];
        let mut numeric = true;
        let mut count = 0;
        let mut total = 0usize;
        let mut absent: Vec<_> = filter.keys().collect();
        let proposed = suggestion(filter);
        let mut suggestions = 0usize;
        rows.each(|row|{
            if total.is_multiple_of(256){ensure!(!stop.is_cancelled(),"cancelled")}
            total+=1;
            absent.retain(|k|member(row,k).is_none());
            if !matches(row,filter){
                if count==0 && proposed.as_ref().is_some_and(|p|matches(row,p)){suggestions+=1}
                return Ok(())
            }
            if let Some(op) = &self.aggregate {
                stats.add(row, key, op)?;
            } else if let Some(fields) = &self.fields {
                let mut projection = Map::new();
                for k in fields {
                    let v=member(row,k).ok_or_else(||{
                        invalid(format!("Field {k} is missing in retained row {count}; inspect the exact field names"))
                    })?;
                    numeric &= v.is_number();
                    projection.insert(k.clone(), v.into_owned());
                }
                selected.push(Value::Object(projection));
            } else {
                selected.push(row.clone());
            }
            count += 1;
            Ok(())
        })?;
        if total > 0
            && let Some(k) = absent.first()
        {
            return Err(invalid(format!(
                "Filter field {k} is absent from the retained rows; inspect the exact field names"
            )));
        }
        let mut args = json!({"id":self.id,"path":out["path"]});
        out["rows"] = json!(total);
        out["retainedComplete"] = json!(true);
        out["read"] =
            json!({"tool":"result_read","arguments":{"id":self.id,"path":out["path"],"all":true}});
        if let Some(fields) = &self.fields {
            args["fields"] = json!(fields);
            out["fields"] = json!(fields);
            if fields.len() == 1 && numeric {
                let mut next =
                    json!({"id":self.id,"path":out["path"],"aggregate":"sum","field":fields[0]});
                if let Some(filter) = &self.filter {
                    next["where"] = filter.clone()
                }
                out["next"] = json!({"tool":"result_read","arguments":next,"guidance":"For a sum of this numeric column, use this call; it computes over all retained rows."});
            }
        }
        if let Some(op) = &self.aggregate {
            args["aggregate"] = json!(op);
            out["aggregate"] = json!(op);
            if let Some(key) = &self.field {
                args["field"] = json!(key);
                out["field"] = json!(key)
            }
            if op == "summary" {
                out["retainedRows"] = json!(total)
            }
            out["value"] = stats.finish(op);
        } else {
            out["value"] = Value::Array(selected)
        }
        if self.filter.is_some() {
            out["where"] = json!(filter);
            out["matchedRows"] = json!(count);
            out["retainedRows"] = json!(total);
            if count == 0
                && let Some(suggested) = proposed
            {
                let n = suggestions;
                if n > 0 {
                    args["where"] = json!(suggested);
                    out["ready"] = json!(false);
                    out["error"] = json!(
                        "The literal equality filter matched zero rows and appears to include an operator. where takes literal values only, for example {status:\"open\"}; omit the equality operator from the value. Verify filterMismatch and use retry if that is the intended value; the original zero result below is unchanged."
                    );
                    out["filterMismatch"] = json!({"requestedWhere":filter,"suggestedWhere":suggested,"suggestedMatchedRows":n,"meaning":"The original literal filter matched zero rows. The suggested literal values match retained rows; verify their intent before retrying. No filter was changed automatically."});
                    out["retry"] = json!({"tool":"result_read","arguments":args});
                }
            }
        }
        Ok(total)
    }
}
