use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use std::fs;

fn result(body: &str) -> (tempfile::TempDir, Query) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("results");
    fs::create_dir(&dir).unwrap();
    let q = Query {
        id: "example001".into(),
        max_bytes: 128,
        public_url: "http://localhost:4000".into(),
        ..Default::default()
    };
    let stored = format!(
        r#"{{"id":"{}","kind":"view","owner":{{"scopeKey":"owner"}},"toolResponse":true,"bodyBytes":{},"data":{body}}}"#,
        q.id,
        body.len()
    );
    fs::write(dir.join("example001.json"), stored).unwrap();
    (tmp, q)
}
fn read(root: &tempfile::TempDir, q: &Query) -> Result<Value> {
    q.read(root.path(), "owner", CancellationToken::new())
}

#[test]
fn utf8_boundary_and_cursor_are_exact() {
    let value = format!("\"{}🥐💻\"", "a".repeat(126));
    let (home, mut q) = result(&value);
    let first = read(&home, &q).unwrap();
    assert_eq!(first["text"].as_str().unwrap().len(), 127);
    assert_eq!(first["totalBytes"], value.len());
    let hash = digest("example001\0");
    let encode =
        |offset| URL_SAFE_NO_PAD.encode(format!(r#"{{"hash":"{hash}","offset":{offset}}}"#));
    assert_eq!(first["nextCursor"], encode(127));
    q.cursor = encode(128);
    assert!(read(&home, &q).unwrap_err().to_string().contains("UTF-8"));
    q.cursor = encode(127);
    let last = read(&home, &q).unwrap();
    assert_eq!(last["text"], "🥐💻\"");
    assert!(last["nextCursor"].is_null());
    q.cursor = encode(150);
    assert!(read(&home, &q).is_err());
}
#[test]
fn never_serve_another_owner_or_changed_header() {
    let (home, mut q) = result(r#"{"rows":[{"n":1}]}"#);
    for all in [true, false] {
        q.all = all;
        assert!(
            q.read(home.path(), "elsewhere", CancellationToken::new())
                .is_err()
        );
        q.webui_user = Some("other".into());
        assert!(read(&home, &q).is_err());
        q.webui_user = None;
        read(&home, &q).unwrap();
    }
    let file = home.path().join("results/example001.json");
    let text = fs::read_to_string(&file).unwrap();
    fs::write(file, text.replace("example001", "example002")).unwrap();
    assert!(read(&home, &q).is_err());
    q.all = true;
    assert!(read(&home, &q).is_err());
}
#[cfg(unix)]
#[test]
fn refuse_links_to_results_or_directories() {
    use std::os::unix::fs::symlink;
    let (home, q) = result("null");
    let dir = home.path().join("results");
    let file = dir.join("example001.json");
    let target = home.path().join("private");
    fs::rename(&file, &target).unwrap();
    symlink(&target, &file).unwrap();
    assert!(read(&home, &q).is_err());
    fs::remove_file(&file).unwrap();
    fs::rename(target, &file).unwrap();
    fs::rename(&dir, home.path().join("other")).unwrap();
    symlink(home.path().join("other"), &dir).unwrap();
    assert!(read(&home, &q).is_err());
}
#[test]
fn streaming_reducer_preserves_metadata_and_aborts_on_bad_input() {
    let (home, mut q) =
        result(r#"{"rows":[{"n":"bad","test":false},{"n":2.5,"test":true}],"total":3}"#);
    q.field = Some("n".into());
    q.aggregate = Some("summary".into());
    let err = read(&home, &q).unwrap_err();
    assert_eq!(
        err.downcast_ref::<Fault>().unwrap().code,
        "DT_CONTEXT_ARGUMENT"
    );
    assert!(err.to_string().contains("invalid row 0"));
    q.filter = Some(json!({"test":true}));
    let v = read(&home, &q).unwrap();
    assert_eq!(v["retainedRows"], 2);
    assert_eq!(v["value"]["avg"], 2.5);
    assert_eq!(v["sourceCoverage"]["omitted"], json!(["rows"]));
    assert_eq!(v["sourceComplete"], false);
    let stop = CancellationToken::new();
    stop.cancel();
    assert!(q.read(home.path(), "owner", stop).is_err());
}
#[test]
fn view_envelope_bytes_never_enter_the_response() {
    let (home, mut q) = result(r#"{"rows":[{"n":1}],"data":[2]}"#);
    let mut huge = vec![b' '; 20_000_000];
    huge[0] = b'"';
    huge[19_999_999] = b'"';
    let mut count = 0;
    let mut out = json!({});
    q.page(
        huge.len(),
        |i, n| {
            count += n;
            Ok(huge[i..i + n].to_vec())
        },
        &mut out,
    )
    .unwrap();
    assert_eq!(count, 132);
    q.path = "/data".into();
    assert_eq!(read(&home, &q).unwrap()["text"], "[2]");
    q.path = "/owner".into();
    assert!(read(&home, &q).is_err());
}
