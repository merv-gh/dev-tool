//! Shared catalog reads for the private dt.tool/v1 adapter. Tool admission,
//! deployment-specific route annotations and site configuration come from the
//! existing registry. No user-supplied path, SQL or endpoint enters this API.
mod index;
mod results;
use crate::{auth, digest, nonce};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    env, fmt, fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, process::Command, sync::Semaphore, time::timeout};
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
struct Fault {
    code: &'static str,
    message: String,
}
impl fmt::Display for Fault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Fault {}
impl Fault {
    fn index(message: &'static str) -> Self {
        Self {
            code: "DT_CATALOG_INDEX",
            message: message.into(),
        }
    }
}
fn fail(code: &'static str, message: &'static str) -> anyhow::Error {
    Fault {
        code,
        message: message.into(),
    }
    .into()
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Args {
    env: String,
    q: String,
    object: String,
    direction: String,
    cursor: String,
    generation: String,
    limit: i64,
    live: Vec<String>,
    has_live: bool,
}
struct Terms {
    words: Vec<String>,
    kind: Option<String>,
}
impl Terms {
    fn parse(q: &str) -> Result<Self> {
        if q.len() > 8192 {
            return Err(fail(
                "DT_ARGUMENT_INVALID",
                "Catalog query must be at most 8 KiB",
            ));
        }
        let mut words = vec![];
        let mut kind = None;
        for word in q
            .to_lowercase()
            .split(|c: char| c.is_whitespace() || c == '\u{feff}')
            .filter(|w| !w.is_empty())
        {
            match word.strip_suffix(':') {
                Some(
                    k @ ("pg" | "pgfn" | "es" | "kafka" | "consul" | "svc" | "api" | "site"
                    | "repo" | "docs"),
                ) => kind = Some(k.to_owned()),
                _ => words.push(word.to_owned()),
            }
        }
        Ok(Self { words, kind })
    }
    fn matches(&self, line: &str) -> bool {
        self.words.iter().all(|w| line.contains(w))
    }
}

// Read a legacy text cache without bringing the entire catalog into memory.
fn stream(
    file: &Path,
    terms: &Terms,
    limit: usize,
    stop: &CancellationToken,
) -> Result<Vec<String>> {
    if !file.try_exists()? {
        return Ok(vec![]);
    }
    ensure!(file.symlink_metadata()?.is_file(), "Invalid catalog file");
    let mut reader = BufReader::new(fs::File::open(file)?);
    let mut direct = vec![];
    let mut related = vec![];
    let mut bytes = 0;
    let mut line = String::new();
    loop {
        ensure!(!stop.is_cancelled(), "cancelled");
        line.clear();
        let size = reader.by_ref().take((1 << 20) + 2).read_line(&mut line)?;
        if size == 0 {
            break;
        }
        if line.ends_with('\n') {
            line.pop();
        }
        if line.len() > 1 << 20 {
            return Err(Fault::index("Catalog line exceeds streaming budget").into());
        }
        if let Some(kind) = &terms.kind
            && !line.strip_prefix(kind).is_some_and(|s| s.starts_with(' '))
        {
            continue;
        }
        let lower = line.to_lowercase();
        if !terms.matches(&lower) {
            continue;
        }
        let main = lower
            .split_once(" | used by: ")
            .map_or(lower.as_str(), |p| p.0);
        let batch = if terms.matches(main) {
            &mut direct
        } else {
            &mut related
        };
        if batch.len() < limit {
            bytes += line.len();
            if bytes > 16 << 20 {
                return Err(fail(
                    "DT_RESULT_TOO_LARGE",
                    "Catalog results exceed streaming budget, reduce limit",
                ));
            }
            batch.push(std::mem::take(&mut line));
        }
        if direct.len() >= limit {
            break;
        }
    }
    direct.extend(related.into_iter().take(limit - direct.len()));
    Ok(direct)
}

fn overlay(found: Vec<String>, a: &Args, terms: &Terms) -> Vec<String> {
    if !matches!(terms.kind.as_deref(), None | Some("api" | "site")) {
        return found;
    }
    let mut seen = HashSet::new();
    let live = a
        .live
        .iter()
        .filter(|s| {
            let kind = s.split_once(' ').map(|p| p.0);
            matches!(kind, Some("api" | "site"))
                && (terms.kind.is_none() || kind == terms.kind.as_deref())
                && terms.matches(&s.to_lowercase())
        })
        .take(a.limit as usize)
        .cloned();
    live.chain(found)
        .filter(|s| {
            let key = if s.starts_with("api ") {
                s.split(' ').take(4).collect::<Vec<_>>().join(" ")
            } else if s.starts_with("site ") {
                s.split(' ').take(2).collect::<Vec<_>>().join(" ")
            } else {
                s.clone()
            };
            seen.insert(key)
        })
        .take(a.limit as usize)
        .collect()
}

fn run(root: &Path, tool: &str, mut a: Args, stop: CancellationToken) -> Result<Value> {
    let find = tool == "find";
    let usage = tool == "catalog_usage";
    if !(find || usage || tool == "catalog_search") {
        return Err(fail("DT_TOOL_UNKNOWN", "Unknown catalog tool"));
    }
    if a.env.is_empty()
        || !a
            .env
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
    {
        return Err(Fault::index("Invalid environment").into());
    }
    let dir = root.join(&a.env);
    if dir.try_exists()? {
        ensure!(
            dir.symlink_metadata()?.is_dir(),
            "Invalid catalog directory"
        );
    }
    let text = dir.join("catalog.txt");
    if find && !a.has_live && !text.try_exists()? {
        return Ok(json!([format!(
            "(catalog for {} is empty: call catalog_sync with env=\"{}\" first)",
            a.env, a.env
        )]));
    }
    if a.limit == 0 {
        a.limit = 50
    }
    a.limit = a.limit.clamp(1, if find { 300 } else { 500 });
    if a.direction.is_empty() {
        a.direction = "users".into()
    }
    if usage {
        a.q.clear()
    } else {
        a.object.clear()
    }
    let terms = Terms::parse(&a.q)?;
    let page = index::page(&dir.join("catalog.sqlite"), &a, &terms, usage, stop.clone())?;
    if usage {
        return Ok(page.unwrap_or_else(||json!({"results":[],"complete":false,"gaps":["Refresh catalog_sync what=index first"]})));
    }
    let lines = if let Some(page) = page {
        if !find {
            return Ok(page);
        }
        page["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["line"].as_str().unwrap().to_owned())
            .collect()
    } else {
        if !a.cursor.is_empty() || !a.generation.is_empty() {
            return Err(fail(
                "DT_CATALOG_GENERATION",
                "This cache has no retained index generation; refresh catalog_sync what=index first",
            ));
        }
        stream(&text, &terms, a.limit as usize, &stop)?
    };
    let lines = overlay(lines, &a, &terms);
    if find {
        if lines.is_empty() {
            return Ok(json!([format!(
                "(no match for \"{}\" in {}: try fewer or shorter words, a kind prefix, or catalog_sync if it should exist)",
                a.q, a.env
            )]));
        }
        Ok(json!(lines))
    } else {
        Ok(
            json!({"protocol":"dt.catalog-page/v1","env":a.env,"generation":null,"backend":"stream",
        "results":lines.iter().map(|s|json!({"line":s})).collect::<Vec<_>>(),"nextCursor":null,"complete":false,
        "gaps":["Legacy streaming cache; refresh an index for stable pagination."]}),
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    protocol: String,
    request_id: String,
    tool: String,
    arguments: Value,
    context: Option<Context>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    principal_id: String,
    story_id: String,
    scope_key: String,
}
impl Context {
    fn valid(&self, h: &HeaderMap) -> bool {
        [
            ("x-dt-principal", &self.principal_id),
            ("x-dt-story", &self.story_id),
            ("x-dt-scope", &self.scope_key),
        ]
        .iter()
        .all(|(k, v)| !v.is_empty() && h.get(*k).is_some_and(|x| x.as_bytes() == v.as_bytes()))
            && self.scope_key == digest(format!("{}\0{}", self.principal_id, self.story_id))[..32]
    }
}

#[derive(Clone)]
struct Catalog {
    root: PathBuf,
    key: String,
    slots: Arc<Semaphore>,
    result_slots: Arc<Semaphore>,
    team: bool,
}

async fn read(
    State(c): State<Catalog>,
    h: HeaderMap,
    Json(q): Json<Request>,
) -> Result<Json<Value>, StatusCode> {
    if !auth(&h, &c.key) || !q.context.as_ref().map_or(!c.team, |s| s.valid(&h)) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if q.protocol != "dt.tool/v1" || q.request_id.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut response = json!({"protocol":q.protocol,"tool":q.tool,"requestId":q.request_id});
    let stop = CancellationToken::new();
    // Dropping the HTTP future also interrupts a long FTS query or text scan.
    let _guard = stop.clone().drop_guard();
    let execute = async move {
        let is_result = q.tool == "result_read";
        let slot = if is_result { c.result_slots } else { c.slots }
            .acquire_owned()
            .await?;
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            let bad_args = |_| fail("DT_ARGUMENT_INVALID", "Invalid private tool arguments");
            if is_result {
                let args: results::Query = serde_json::from_value(q.arguments).map_err(bad_args)?;
                let scope = q
                    .context
                    .as_ref()
                    .map_or("legacy", |s| s.scope_key.as_str());
                args.read(&c.root, scope, stop)
            } else {
                let args = serde_json::from_value(q.arguments).map_err(bad_args)?;
                run(&c.root, &q.tool, args, stop)
            }
        })
        .await?
    };
    match timeout(Duration::from_secs(28), execute).await {
        Ok(Ok(value)) => response["result"] = value,
        Ok(Err(e)) => {
            let fault = e.downcast_ref::<Fault>();
            response["error"] = json!({"code":fault.map_or("DT_CATALOG_INDEX",|f|f.code),"message":fault.map_or("Local read failed",|f|f.message.as_str())});
            if fault.is_none() {
                eprintln!("catalog read failed: {e}")
            }
        }
        Err(_) => response["error"] = json!({"code":"DT_TIMEOUT","message":"Local read timed out"}),
    };
    Ok(Json(response))
}

pub(crate) struct Service {
    listener: TcpListener,
    api: Router,
    key: String,
}
impl Service {
    pub async fn new(home: &Path, team: bool) -> Result<Self> {
        let root = env::var_os("DT_CACHE_DIR")
            .filter(|p| !p.is_empty())
            .map_or_else(|| home.join("cache"), PathBuf::from);
        let key = nonce();
        let c = Catalog {
            root,
            key: key.clone(),
            slots: Arc::new(Semaphore::new(4)),
            result_slots: Arc::new(Semaphore::new(2)),
            team,
        };
        let api = Router::new()
            .route("/tools", post(read))
            .layer(DefaultBodyLimit::max(16 << 20))
            .with_state(c);
        Ok(Self {
            listener: TcpListener::bind("127.0.0.1:0").await?,
            api,
            key,
        })
    }
    pub fn configure(&self, cmd: &mut Command) -> Result<()> {
        cmd.env(
            "DT_RUST_CATALOG_URL",
            format!("http://{}/tools", self.listener.local_addr()?),
        )
        .env("DT_RUST_CATALOG_TOKEN", &self.key);
        Ok(())
    }
    pub async fn serve(self) -> std::io::Result<()> {
        axum::serve(self.listener, self.api).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn args() -> Args {
        Args {
            env: "dev".into(),
            ..Default::default()
        }
    }

    #[test]
    fn cannot_select_cache_paths_or_override_the_tool() {
        let home = tempfile::tempdir().unwrap();
        for env in ["", "..", "DEV/../private", "C:", "x\\y", "a.b"] {
            let a = Args {
                env: env.into(),
                ..args()
            };
            assert!(run(home.path(), "find", a, CancellationToken::new()).is_err());
        }
        assert!(
            run(
                home.path(),
                "catalog_manage",
                args(),
                CancellationToken::new()
            )
            .is_err()
        );
        assert!(serde_json::from_value::<Args>(json!({"env":"dev","root":"/etc"})).is_err());
    }

    #[test]
    fn private_context_is_bound_to_both_identity_headers() {
        let mut h = HeaderMap::new();
        let scope = digest("viewer\0one")[..32].to_owned();
        h.insert("x-dt-principal", "viewer".parse().unwrap());
        h.insert("x-dt-story", "one".parse().unwrap());
        h.insert("x-dt-scope", scope.parse().unwrap());
        let mut context = Context {
            principal_id: "viewer".into(),
            story_id: "one".into(),
            scope_key: scope,
        };
        assert!(context.valid(&h));
        h.insert("x-dt-story", "two".parse().unwrap());
        assert!(!context.valid(&h));
        context.story_id = "two".into();
        assert!(!context.valid(&h));
    }

    #[test]
    fn stream_stops_on_cancellation_and_caps_records() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("catalog.txt");
        fs::write(&file, b"pg db sales.x ~1: id int").unwrap();
        let terms = Terms::parse("id").unwrap();
        let stop = CancellationToken::new();
        stop.cancel();
        assert!(
            stream(&file, &terms, 10, &stop)
                .unwrap_err()
                .to_string()
                .contains("cancelled")
        );
        fs::write(&file, vec![b'a'; (1 << 20) + 1]).unwrap();
        assert!(
            stream(&file, &terms, 10, &CancellationToken::new())
                .unwrap_err()
                .to_string()
                .contains("budget")
        );
        assert!(Terms::parse(&"é".repeat(4097)).is_err());
    }

    #[test]
    fn read_only_index_rejects_future_schemas_and_huge_escaped_records() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("dev");
        fs::create_dir(&dir).unwrap();
        let db = Connection::open(dir.join("catalog.sqlite")).unwrap();
        db.execute_batch("PRAGMA user_version=2").unwrap();
        let read = || {
            run(
                home.path(),
                "catalog_search",
                args(),
                CancellationToken::new(),
            )
            .unwrap_err()
        };
        assert!(read().to_string().contains("newer"));
        db.execute_batch(
            "PRAGMA user_version=1;
            CREATE TABLE generations(id,revision,at,count,edges);
            INSERT INTO generations VALUES(1,'r','now',1,0);
            CREATE TABLE objects(id,line,start,stop);
            INSERT INTO objects VALUES(1,zeroblob(400000),1,NULL);",
        )
        .unwrap();
        assert_eq!(
            read().downcast_ref::<Fault>().unwrap().code,
            "DT_RESULT_TOO_LARGE"
        );
        assert_eq!(
            db.query_row("SELECT length(line) FROM objects", [], |row| row
                .get::<_, usize>(0))
                .unwrap(),
            400000
        );
    }
}
