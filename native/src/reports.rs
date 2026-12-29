//! Parse only hash-verified bundles. Case paths are relative to the original
//! snapshot. Recovery never has to open the current workspace or execute code.
use crate::{Status, Tool, artifacts};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const MAX_CASES: usize = 50_000;

fn millis(value: f64) -> Result<u64> {
    ensure!(
        value.is_finite() && (0.0..=9_007_199_254_740_991.0).contains(&value),
        "invalid duration"
    );
    Ok(value.round() as u64)
}

fn node(reports: &[String], root: &str) -> Result<Vec<Value>> {
    if reports.is_empty() {
        return Ok(vec![]);
    }
    ensure!(
        reports.len() == 1 && reports[0].len() <= 4 << 20,
        "invalid Node report size"
    );
    fn clean(s: &str) -> String {
        s.replace('\\', "/").trim_start_matches("//?/").to_string()
    }
    ensure!(!root.is_empty(), "missing worker root");
    let prefix = format!("{}/", clean(root));
    let mut cases = Vec::new();
    let mut levels = HashMap::<String, HashSet<u64>>::new();
    let mut failures = HashSet::new();
    for line in reports[0].lines().filter(|l| !l.is_empty()) {
        let v: Value = serde_json::from_str(line).context("invalid Node event JSON")?;
        let d = &v["data"];
        let file = d["file"].as_str().context("missing Node event path")?;
        let path = clean(file);
        let rel = path
            .strip_prefix(&prefix)
            .context("event outside worker root")?;
        ensure!(artifacts::relative(rel), "invalid Node event path");
        let name = d["name"].as_str().context("missing test name")?;
        let depth = d["nesting"].as_u64().context("missing test nesting")?;
        ensure!(depth <= 1024, "excessive test nesting");
        let failed = match v["type"].as_str() {
            Some("test:pass") => false,
            Some("test:fail") => true,
            _ => anyhow::bail!("invalid Node event"),
        };
        let active = levels.entry(rel.into()).or_default();
        let parent = active.iter().any(|n| *n > depth);
        active.retain(|n| *n <= depth);
        active.insert(depth);
        let info = &d["details"];
        let error = &info["error"];
        if info["type"] == "suite"
            || (!failed && (name == file || parent))
            || (failed && error["failureType"] == "subtestsFailed" && failures.contains(rel))
        {
            continue;
        }
        if failed {
            failures.insert(rel.to_owned());
        }
        let status = if failed {
            "failed"
        } else if d["skip"] == true || d["todo"] == true {
            "skipped"
        } else {
            "passed"
        };
        let mut row = json!({"name":if name==file{rel}else{name},"class":rel,"file":rel,
            "status":status,"ms":millis(info["duration_ms"].as_f64().unwrap_or_default())?});
        let cause = error
            .get("cause")
            .filter(|c| c.is_object())
            .unwrap_or(error);
        for (key, fallback) in [
            ("message", "message"),
            ("type", "failureType"),
            ("stack", "stack"),
        ] {
            let from = if key == "type" { "name" } else { key };
            if let Some(text) = cause[from]
                .as_str()
                .filter(|s| !s.is_empty())
                .or(error[fallback].as_str())
            {
                row[key] = json!(text)
            }
        }
        if let Some(expected) = cause.get("expected") {
            row["expected"] = expected.clone();
            if let Some(actual) = cause.get("actual") {
                row["actual"] = actual.clone();
            }
        }
        ensure!(cases.len() < MAX_CASES, "too many test cases");
        cases.push(row);
    }
    Ok(cases)
}

fn junit(reports: &[String]) -> Result<Vec<Value>> {
    let mut cases = Vec::new();
    for report in reports {
        let options = roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 250_000,
            ..Default::default()
        };
        let doc = roxmltree::Document::parse_with_options(report, options)
            .context("invalid JUnit XML")?;
        ensure!(
            matches!(
                doc.root_element().tag_name().name(),
                "testsuite" | "testsuites"
            ),
            "missing JUnit suite"
        );
        for case in doc.descendants().filter(|e| e.has_tag_name("testcase")) {
            ensure!(
                case.parent().is_some_and(|p| p.has_tag_name("testsuite")),
                "invalid JUnit testcase parent"
            );
            let failure = case
                .children()
                .find(|e| e.has_tag_name("failure") || e.has_tag_name("error"));
            let skipped = case.children().any(|e| e.has_tag_name("skipped"));
            let status = match failure {
                Some(f) if f.has_tag_name("error") => "error",
                Some(_) => "failed",
                None if skipped => "skipped",
                None => "passed",
            };
            let name = case
                .attribute("name")
                .filter(|s| !s.is_empty())
                .context("missing JUnit test name")?;
            let class = case.attribute("classname").unwrap_or_default();
            let ms = millis(
                case.attribute("time")
                    .filter(|s| !s.is_empty())
                    .unwrap_or("0")
                    .parse::<f64>()?
                    * 1000.,
            )?;
            let output = case
                .children()
                .find(|e| e.has_tag_name("system-out"))
                .and_then(|e| e.text())
                .unwrap_or("");
            let start = output.char_indices().rev().nth(3999).map_or(0, |(i, _)| i);
            let mut row = json!({"class":class,"name":name,"status":status,"ms":ms,
                "message":failure.map(|e|e.attribute("message").unwrap_or("")),
                "type":failure.map(|e|e.attribute("type").unwrap_or("")),
                "stack":failure.map(|e|e.text().unwrap_or("")),
                "output":&output[start..]});
            if let Some(file) = case.attribute("file").filter(|s| artifacts::relative(s)) {
                row["file"] = json!(file);
            }
            ensure!(cases.len() < MAX_CASES, "too many test cases");
            cases.push(row);
        }
    }
    Ok(cases)
}

pub(crate) fn parse(s: &Status, profile: Tool) -> Result<Vec<Value>> {
    ensure!(
        s.terminal() && !s.cleanup_pending && s.artifact.is_some(),
        "report bundle not verified"
    );
    match profile {
        Tool::Node => node(&s.reports, &s.root),
        Tool::Gradle | Tool::Maven => junit(&s.reports),
    }
}

pub(crate) fn summary(s: &Status, profile: Tool) -> Result<Value> {
    let cases = parse(s, profile)?;
    let count = |status: &str| cases.iter().filter(|v| v["status"] == status).count();
    let (passed, failed, errors, skipped) = (
        count("passed"),
        count("failed"),
        count("error"),
        count("skipped"),
    );
    let outcome = if s.state == "timeout" {
        "timeout"
    } else if s.state == "finished"
        && s.postgres
            .as_ref()
            .is_some_and(|p| p.prepare_only && p.saved_revision.is_some())
    {
        "database-prepared"
    } else if cases.is_empty() {
        "no-tests-ran"
    } else if skipped == cases.len() {
        "all-tests-skipped"
    } else if s.state == "finished" && s.code == Some(0) && passed > 0 && failed + errors == 0 {
        "passed"
    } else {
        "failed"
    };
    let failures:Vec<_>=cases.iter().filter(|v|v["status"]=="failed"||v["status"]=="error").take(10)
        .map(|v|json!({"test":format!("{}#{}",v["class"].as_str().unwrap_or_default().rsplit('.').next().unwrap_or_default(),v["name"].as_str().unwrap_or_default()).chars().take(500).collect::<String>(),
            "status":v["status"],"message":v["message"].as_str().unwrap_or_default().chars().take(300).collect::<String>()})).collect();
    Ok(
        json!({"outcome":outcome,"counts":{"tests":cases.len(),"passed":passed,"failed":failed,"errors":errors,"skipped":skipped},
        "failures":failures,"ms":s.elapsed_ms,"exit":s.code,"mode":"build"}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evidence::Artifact;
    fn receipt(text: &str) -> Status {
        let reports = vec![text.to_string()];
        Status {
            root: "/src".into(),
            state: "finished".into(),
            code: Some(0),
            artifact: Some(Artifact::pack(&reports).unwrap().0),
            reports,
            ..Default::default()
        }
    }
    #[test]
    fn xml_requires_real_successful_cases() {
        let mut s = receipt(
            r#"<testsuite><testcase name='a &amp; b' classname='X' time='0.0126'><system-out><![CDATA[<failure/>]]></system-out></testcase></testsuite>"#,
        );
        assert_eq!(parse(&s, Tool::Gradle).unwrap()[0]["ms"], 13);
        assert_eq!(summary(&s, Tool::Maven).unwrap()["outcome"], "passed");
        s.code = Some(1);
        assert_eq!(summary(&s, Tool::Maven).unwrap()["outcome"], "failed");
        for (xml, outcome) in [
            ("<testsuite/>", "no-tests-ran"),
            (
                "<testsuite><testcase name='test'><skipped/></testcase></testsuite>",
                "all-tests-skipped",
            ),
            (
                "<testsuite><testcase name='x'><error type='Exception'/></testcase></testsuite>",
                "failed",
            ),
        ] {
            assert_eq!(
                summary(&receipt(xml), Tool::Gradle).unwrap()["outcome"],
                outcome
            );
        }
        for bad in [
            "<testsuite><testcase name='stale'/>",
            "<!DOCTYPE test [<!ENTITY x 'test'>]><testsuite/>",
            "<testcase name='bad'/>",
        ] {
            assert!(parse(&receipt(bad), Tool::Gradle).is_err());
        }
    }
    #[test]
    fn node_parents_and_skipped_cases_are_not_passes() {
        let event = |depth, skip, path: &str| {
            json!({"type":"test:pass","data":{"file":path,"nesting":depth,"name":"child","skip":skip}}).to_string()
        };
        let s = receipt(&format!(
            "{}\n{}",
            event(1, true, "/src/t.js"),
            event(0, false, "/src/t.js")
        ));
        assert_eq!(
            summary(&s, Tool::Node).unwrap()["outcome"],
            "all-tests-skipped"
        );
        for bad in ["/elsewhere/t.js", "/src/../t.js", "/src/x:y"] {
            assert!(parse(&receipt(&event(0, false, bad)), Tool::Node).is_err());
        }
    }
}
