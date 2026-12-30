use crate::{
    Api, Build, Status, Tool,
    admission::{Admission, Resources, Scheduler, Ticket},
    artifacts, auth, digest, id,
    journal::Journal,
    now, runtime, token,
};
use anyhow::{Result, bail, ensure};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::Response,
    routing::{get, post, put},
};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct Worker {
    engine: Option<String>,
    leases: Option<Arc<crate::leases::Manager>>,
    home: PathBuf,
    journal: Journal,
    key: String,
    capacity: Scheduler,
    host: bool,
    active: Arc<Mutex<HashMap<String, Task>>>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
}
struct Pending {
    _pin: Option<Arc<crate::leases::Pin>>,
    scope: String,
    _reservation: Ticket,
}
#[derive(Clone)]
pub(crate) struct Task {
    pub engine: Option<String>,
    pub pin: Option<Arc<crate::leases::Pin>>,
    pub stop: CancellationToken,
    private_output: bool,
    pub status: Arc<Mutex<Status>>,
}
impl Task {
    pub fn update(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().unwrap())
    }
    pub fn status(&self) -> Status {
        let mut s = self.status.lock().unwrap().clone();
        if self.private_output {
            s.output.clear();
            s.reports.clear();
        }
        s
    }
}
impl Worker {
    async fn reconcile(&self, run: &str, mut s: Status) -> Result<()> {
        ensure!(id(run), "invalid receipt");
        if !s.terminal() {
            s.state = "interrupted".into();
            s.message = "worker restarted, effects unknown".into();
        }
        let work = self.home.join("work").join(run);
        s.cleanup_pending = !self.host && runtime::cleanup(run).await.is_err();
        if !s.cleanup_pending && work.try_exists()? {
            s.cleanup_pending = fs::remove_dir_all(work).is_err();
        }
        self.journal.finish(run, &s)?;
        let mut pending = self.pending.lock().unwrap();
        if s.cleanup_pending {
            pending.entry(run.to_owned()).or_insert_with(|| Pending {
                _pin: None,
                scope: s.scope,
                _reservation: self.capacity.recover(
                    s.admission
                        .map_or_else(|| Resources::build(true, 8), |a| a.requested),
                ),
            });
        } else {
            pending.remove(run);
        }
        Ok(())
    }

    async fn sweep(self) {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            if let Err(e) = self.journal.expire_databases() {
                eprintln!("checkpoint cleanup: {e}");
            }
            let runs: Vec<_> = self.pending.lock().unwrap().keys().cloned().collect();
            for run in runs {
                if let Ok(s) = self.get(&run)
                    && let Err(e) = self.reconcile(&run, s).await
                {
                    eprintln!("cleanup retry for {run}: {e}");
                }
            }
        }
    }

    fn cas(&self, scope: &str) -> PathBuf {
        self.home.join("cas").join(scope)
    }
    fn get(&self, run: &str) -> Result<Status> {
        ensure!(id(run), "invalid run");
        if let Some(task) = self.active.lock().unwrap().get(run) {
            let mut status = task.status();
            status.reports.clear();
            return Ok(status);
        }
        self.journal
            .get(run)?
            .ok_or_else(|| crate::MissingRun.into())
    }
    fn start(&self, b: Build) -> Result<Status> {
        ensure!(
            self.host || cfg!(target_os = "linux"),
            "Docker worker needs Linux"
        );
        validate(&b, self.host)?;
        let encoded = serde_json::to_vec(&b)?;
        let manifest = digest(&encoded);
        let mut map = self.active.lock().unwrap();
        if let Some(s) = self.journal.get(&b.run)? {
            ensure!(s.manifest == manifest, "conflicting dispatch");
            return Ok(map.get(&b.run).map(Task::status).unwrap_or(s));
        }

        ensure!(
            !map.values()
                .any(|task| task.status.lock().unwrap().scope == b.scope),
            "workspace cache busy, inspect the previous run"
        );
        ensure!(
            !self
                .pending
                .lock()
                .unwrap()
                .values()
                .any(|p| p.scope.is_empty() || p.scope == b.scope),
            "workspace has pending cleanup"
        );
        let requested = Resources::routed(
            b.postgres,
            b.routes.len(),
            b.routes.iter().any(|r| r.network),
        );
        let engine = self
            .engine
            .as_ref()
            .filter(|_| b.lease.is_none() && !b.database.as_ref().is_some_and(|db| db.prepare_only))
            .and_then(|image| {
                crate::testcontainers::reserve(b.tool, requested, self.capacity.snapshot().total)
                    .map(|budget| (image.clone(), budget))
            });
        let (engine, requested) = match engine {
            Some((image, total)) => (Some(image), total),
            None => (None, requested),
        };
        let ticket =
            self.capacity
                .submit(b.lane.clone().unwrap_or_default(), requested, encoded.len())?;
        let s = Status {
            lease: b.lease.clone(),
            admission: Some(Admission {
                requested,
                queue_ms: None,
            }),
            scope: b.scope.clone(),
            state: "queued".into(),
            manifest,
            ..Default::default()
        };
        let stop = CancellationToken::new();
        let pin = if let Some(reference) = &b.lease {
            let manager = self
                .leases
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("service environments unavailable"))?;
            Some(Arc::new(manager.pin(
                &b.lane.as_ref().unwrap().principal,
                reference,
                stop.clone(),
            )?))
        } else {
            None
        };
        self.journal.accept(&b.run, &s, b.expires, b.generation)?;
        let task = Task {
            engine,
            pin,
            private_output: b.repository.is_some(),
            stop,
            status: Arc::new(Mutex::new(s.clone())),
        };
        map.insert(b.run.clone(), task.clone());
        let worker = self.clone();
        tokio::spawn(async move {
            worker.run(b, task, ticket).await;
        });
        Ok(s)
    }
    async fn run(self, b: Build, task: Task, mut ticket: Ticket) {
        let start = Instant::now();
        let run = &b.run;
        let left = Duration::from_secs(b.expires.saturating_sub(now()));
        let stop = task.stop.clone();
        let timer = tokio::spawn(async move {
            tokio::time::sleep(left).await;
            stop.cancel()
        });
        let admitted = tokio::select! {
         biased;
         _=task.stop.cancelled()=>false,
         p=ticket.wait()=>p.is_ok(),
        };
        task.update(|s| {
            s.admission.as_mut().unwrap().queue_ms = Some(start.elapsed().as_millis() as u64)
        });
        let mut database = None;
        let result = if admitted {
            let cas = self.cas(&b.scope);
            let work = self.home.join("work").join(run);
            let state = self.home.clone();
            let source = work.join("src");
            let res = async {
                self.journal.running(run)?;
                ensure!(!task.stop.is_cancelled(), "cancelled");
                task.update(|s| s.state = "running".into());
                fs::create_dir(&work)?;
                let files = b.files.clone();
                let root = source.clone();
                tokio::task::spawn_blocking(move || artifacts::materialize(&files, &cas, &root))
                    .await??;
                ensure!(!task.stop.is_cancelled(), "cancelled");
                if b.database.is_some() {
                    let journal = self.journal.clone();
                    let build = b.clone();
                    database =
                        tokio::task::spawn_blocking(move || journal.database(&build)).await??;
                }
                runtime::run(&b, &source, &state, &task, self.host, database.as_mut()).await
            }
            .await;
            if !task.status.lock().unwrap().cleanup_pending
                && let Err(e) = fs::remove_dir_all(&work)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                task.update(|s| s.cleanup_pending = true)
            }
            res
        } else {
            Err(anyhow::anyhow!("cancelled before admission"))
        };
        timer.abort();
        let mut receipt = task.status.lock().unwrap().clone();
        {
            let s = &mut receipt;
            s.elapsed_ms = start.elapsed().as_millis() as u64;
            s.state = if task.stop.is_cancelled() {
                if now() >= b.expires {
                    "timeout"
                } else {
                    "cancelled"
                }
            } else if result.is_err() || s.cleanup_pending {
                "failed"
            } else {
                "finished"
            }
            .into();
            if let Err(e) = result {
                s.message = e.to_string()
            }
        }
        // Mask private URL bindings before writing the immutable report.
        // The build receives neither the worker token nor route capabilities.
        let mut secrets: Vec<_> = b
            .bindings
            .values()
            .chain(b.repository.iter().flat_map(|r| r.values()))
            .filter(|v| !v.is_empty())
            .collect();
        secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
        secrets.dedup();
        for value in secrets {
            let xml = value
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('"', "&quot;")
                .replace(char::from(39), "&apos;");
            for text in receipt
                .reports
                .iter_mut()
                .chain([&mut receipt.output, &mut receipt.message])
            {
                *text = text.replace(value, "***").replace(&xml, "***");
            }
        }
        // Keep the reservation until the terminal receipt and its event have
        // committed. Never announce success during an I/O failure.
        let database = database.map(Arc::new);
        loop {
            let database = database.clone();
            let journal = self.journal.clone();
            let id = run.clone();
            let status = receipt.clone();
            match tokio::task::spawn_blocking(move || {
                journal.publish(&id, &status, database.as_deref())
            })
            .await
            {
                Ok(Ok(())) => break,
                Ok(Err(e)) => eprintln!("cannot commit result {run}: {e}"),
                Err(e) => eprintln!("result writer failed for {run}: {e}"),
            }
            task.update(|s| s.message = "waiting for worker journal storage".into());
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
        let mut active = self.active.lock().unwrap();
        active.remove(run);
        if task.status.lock().unwrap().cleanup_pending {
            self.pending.lock().unwrap().insert(
                run.clone(),
                Pending {
                    _pin: task.pin.clone(),
                    scope: b.scope,
                    _reservation: ticket,
                },
            );
        }
    }
}

fn validate(b: &Build, host: bool) -> Result<()> {
    if let Some(reference) = &b.lease {
        reference.validate()?;
        ensure!(
            !host
                && b.lane.is_some()
                && !b.postgres
                && b.database.is_none()
                && b.routes.is_empty()
                && b.bindings.is_empty()
                && !b.resolve_dependencies,
            "lease requires a private Docker build"
        );
    }
    if let Some(repo) = &b.repository {
        repo.validate(
            b.tool,
            !host && b.resolve_dependencies && b.routes.len() == 1 && b.routes[0].network,
        )?;
    }
    if let Some(lane) = &b.lane {
        lane.validate()?;
    }
    ensure!(
        b.revision
            .as_ref()
            .is_none_or(|v| matches!(v.len(), 40 | 64) && v.bytes().all(|c| c.is_ascii_hexdigit())),
        "invalid source revision"
    );
    ensure!(id(&b.run) && id(&b.scope), "invalid run or scope");
    ensure!(
        b.expires > now() && b.expires <= now() + 3610,
        "expired or excessive deadline"
    );
    ensure!(
        b.module == "."
            || artifacts::relative(&b.module) && b.module.split('/').all(|c| !c.starts_with('-')),
        "invalid module"
    );
    ensure!(b.selectors.len() <= 500, "too many test selectors");
    for s in &b.selectors {
        ensure!(
            !s.is_empty() && !s.starts_with('-') && s.len() < 512,
            "invalid selector"
        );
        if b.tool == Tool::Node {
            ensure!(
                artifacts::relative(s)
                    && [".js", ".cjs", ".mjs"].iter().any(|e| s.ends_with(e))
                    && b.files.iter().any(|f| f.path == *s),
                "invalid Node selector"
            );
        } else {
            ensure!(
                s.chars().all(|c| c.is_alphanumeric() || "._$#".contains(c)),
                "invalid JVM selector"
            )
        }
    }
    let network_db = b.postgres && !b.routes.is_empty();
    if network_db {
        ensure!(
            b.routes.len() == 1
                && b.routes[0].network
                && b.database.is_some()
                && b.database_context.as_ref().is_some_and(|s| id(s)),
            "network PostgreSQL requires one laptop route and a database context"
        );
    } else {
        ensure!(b.database_context.is_none(), "unexpected database context");
    }
    let prepare = b.database.as_ref().is_some_and(|c| c.prepare_only);
    if let Some(c) = &b.database {
        c.validate()?;
        ensure!(
            b.postgres && !host && b.lane.is_some() && b.bindings.is_empty(),
            "database choice requires isolated PostgreSQL"
        );
        ensure!(
            !prepare || b.tool == Tool::Node && b.selectors.is_empty(),
            "unexpected test selection during preparation"
        );
    }
    ensure!(
        prepare || b.tool != Tool::Node || !b.selectors.is_empty(),
        "Node test files required"
    );
    ensure!(
        !b.gradle_build_cache
            || (b.tool == Tool::Gradle && b.routes.is_empty() && !b.resolve_dependencies),
        "Gradle build cache is restricted to offline Gradle jobs"
    );
    ensure!(b.routes.len() <= 8, "route limit exceeded");
    ensure!(
        !b.resolve_dependencies || !b.routes.is_empty(),
        "online resolution requires a reviewed route"
    );
    if host && (!b.routes.is_empty() || b.postgres) {
        bail!("host test mode forbids live routes and services")
    }
    for r in &b.routes {
        if r.network {
            ensure!(
                b.routes.len() == 1
                    && b.bindings.is_empty()
                    && r.port == 0
                    && r.host.is_empty()
                    && id(&r.capability),
                "invalid laptop network grant"
            );
            continue;
        }
        ensure!(
            crate::broker::hostname(&r.host) && r.port > 0 && id(&r.capability),
            "invalid route"
        )
    }
    for (k, v) in &b.bindings {
        ensure!(
            k.ends_with("_URL")
                && k.bytes().all(|c| c.is_ascii_uppercase() || c == b'_')
                && v.starts_with("https://")
                && v.len() < 1024
                && !v.contains(['\n', '\r', '@']),
            "only HTTPS URL bindings are accepted"
        );
    }
    artifacts::validate(&b.files)
}

async fn missing(
    State(w): State<Worker>,
    Path(scope): Path<String>,
    Json(hashes): Json<Vec<String>>,
) -> Api<HashSet<String>> {
    Ok(Json((|| -> Result<_> {
        ensure!(
            id(&scope) && hashes.len() <= 20000 && hashes.iter().all(|s| id(s)),
            "invalid blob list"
        );
        let cas = w.cas(&scope);
        Ok(hashes
            .into_iter()
            .filter(|s| !cas.join(s).is_file())
            .collect())
    })()?))
}
async fn upload(
    State(w): State<Worker>,
    Path((scope, sha)): Path<(String, String)>,
    body: Bytes,
) -> Api<bool> {
    let result = tokio::task::spawn_blocking(move || -> Result<bool> {
        ensure!(
            id(&scope) && id(&sha) && digest(&body) == sha && body.len() <= crate::MAX_FILE,
            "invalid blob"
        );
        let cas = w.cas(&scope);
        fs::create_dir_all(&cas)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&cas)?;
        std::io::Write::write_all(&mut tmp, &body)?;
        tmp.persist(cas.join(sha))?;
        Ok(true)
    })
    .await
    .map_err(anyhow::Error::from)??;
    Ok(Json(result))
}
async fn start(State(w): State<Worker>, Json(b): Json<Build>) -> Api<Status> {
    Ok(Json(
        tokio::task::spawn_blocking(move || w.start(b))
            .await
            .map_err(anyhow::Error::from)??,
    ))
}
#[derive(serde::Deserialize)]
struct Inspect {
    chunks: Option<bool>,
    after: Option<u64>,
}
async fn inspect(
    State(w): State<Worker>,
    Path(run): Path<String>,
    axum::extract::Query(query): axum::extract::Query<Inspect>,
) -> Api<Status> {
    let mut status = tokio::task::spawn_blocking(move || -> Result<Status> {
        let mut s = w.get(&run)?;
        if query.chunks != Some(true) {
            w.journal.inline(&run, &mut s)?;
        }
        if let Some(after) = query.after {
            s.events = w.journal.events(&run, after)?;
        }
        Ok(s)
    })
    .await
    .map_err(anyhow::Error::from)??;
    if !status.terminal() && status.output.len() > 1024 {
        let mut start = status.output.len() - 1024;
        while !status.output.is_char_boundary(start) {
            start += 1
        }
        status.output.drain(..start);
    }
    Ok(Json(status))
}
async fn report_part(
    State(w): State<Worker>,
    Path((run, sha, n)): Path<(String, String, usize)>,
    headers: axum::http::HeaderMap,
) -> Result<Bytes, crate::Error> {
    let tag = headers
        .get("if-match")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let manifest = tag
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or_default()
        .to_owned();
    Ok(Bytes::from(
        tokio::task::spawn_blocking(move || w.journal.part(&run, &manifest, &sha, n))
            .await
            .map_err(anyhow::Error::from)??,
    ))
}
async fn cancel(
    State(w): State<Worker>,
    Path(run): Path<String>,
    headers: axum::http::HeaderMap,
) -> Api<Status> {
    Ok(Json(
        tokio::task::spawn_blocking(move || -> Result<Status> {
            ensure!(id(&run), "invalid run");
            let before = w.get(&run)?;
            ensure!(
                headers
                    .get("if-match")
                    .is_some_and(|h| h.as_bytes() == format!("\"{}\"", before.manifest).as_bytes()),
                "dispatch manifest required"
            );
            w.journal.cancel(&run)?;
            if let Some(t) = w.active.lock().unwrap().get(&run) {
                t.stop.cancel()
            }
            let mut s = w.get(&run)?;
            if s.terminal() {
                s.events = w.journal.events(&run, 0)?;
            }
            Ok(s)
        })
        .await
        .map_err(anyhow::Error::from)??,
    ))
}
async fn databases(State(w): State<Worker>, Path(owner): Path<String>) -> Api<serde_json::Value> {
    Ok(Json(serde_json::json!(w.journal.databases(&owner)?)))
}
async fn environments(
    State(w): State<Worker>,
    Json(q): Json<crate::leases::Request>,
) -> Api<serde_json::Value> {
    let manager = w
        .leases
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("Linux Docker worker required"))?;
    Ok(Json(manager.handle(q).await?))
}
async fn info(State(w): State<Worker>) -> Json<serde_json::Value> {
    let admission = w.capacity.snapshot();
    Json(serde_json::json!({
        "protocol":"dt.worker/v1","serviceLeases":w.leases.is_some(),"gradleRepository":!w.host,"postgresSnapshots":!w.host,"networkPostgres":cfg!(all(target_os="linux",target_env="musl")) && !w.host,"laptopNetwork":cfg!(all(target_os="linux",target_env="musl")) && !w.host,"generationFence":true,"reportParts":true,"gradleBuildCache":true,
        "testcontainers":w.engine.is_some(),"host":w.host,"slots":admission.total.slots,"admission":admission
    }))
}
async fn probe(
    State(w): State<Worker>,
    Json(req): Json<crate::Requirements>,
) -> Api<serde_json::Value> {
    let missing = if w.host {
        vec![]
    } else {
        runtime::missing_images(&req).await
    };
    let admission = w.capacity.snapshot();
    let cost = Resources::routed(req.postgres, usize::from(req.relay), req.network);
    let tc = w.engine.is_some()
        && crate::testcontainers::reserve(req.tool, cost, admission.total).is_some();
    Ok(Json(
        serde_json::json!({"protocol":"dt.worker/v1","serviceLeases":w.leases.is_some(),"gradleRepository":!w.host,"postgresSnapshots":!w.host,"networkPostgres":cfg!(all(target_os="linux",target_env="musl")) && !w.host,"laptopNetwork":cfg!(all(target_os="linux",target_env="musl")) && !w.host,"generationFence":true,"reportParts":true,"gradleBuildCache":true,"host":w.host,
        "testcontainers":tc,"ready":missing.is_empty(),"slots":admission.free.slots,"missing":missing,"admission":admission}),
    ))
}
async fn semantic(State(w): State<Worker>, req: Request) -> Response {
    #[cfg(unix)]
    if !w.host {
        return crate::semantic::worker(req, &w.home).await;
    }
    let _ = (w, req);
    crate::semantic::unavailable()
}
async fn check(State(w): State<Worker>, req: Request, next: Next) -> Result<Response, StatusCode> {
    if !auth(req.headers(), &w.key) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(next.run(req).await)
}
pub async fn serve(host: bool) -> Result<()> {
    let key = token()?;
    let home = PathBuf::from(env::var("DT_WORKER_HOME").unwrap_or_else(|_| ".dt-worker".into()));
    if !home.exists() {
        fs::create_dir_all(&home)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&home, fs::Permissions::from_mode(0o700))?;
        }
    }
    let home = home.canonicalize()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            home.metadata()?.permissions().mode() & 0o077 == 0,
            "worker home must be private (mode 0700)"
        );
    }
    let lock = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(home.join("lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)?;
    let n: usize = env::var("DT_WORKER_BUILDS")
        .unwrap_or_else(|_| "2".into())
        .parse()?;
    ensure!((1..=16).contains(&n), "invalid build capacity");
    let mut worker = Worker {
        engine: crate::testcontainers::installed(host).await,
        leases: None,
        journal: Journal::open(&home)?,
        key,
        capacity: Scheduler::new(Resources::worker(n, host)?),
        active: Default::default(),
        pending: Default::default(),
        home: home.clone(),
        host,
    };
    for dir in ["runs", "work", "cas", "cache"] {
        fs::create_dir_all(home.join(dir))?
    }
    for run in worker.journal.recover()? {
        let s = worker.get(&run)?;
        worker.reconcile(&run, s).await?;
    }
    if !host && cfg!(target_os = "linux") {
        worker.leases = Some(crate::leases::Manager::open(
            &home,
            worker.capacity.clone(),
        )?);
    }
    tokio::spawn(worker.clone().sweep());
    let app = Router::new()
        .route("/v1/semantic/{*operation}", get(semantic).post(semantic))
        .route("/v1/info", get(info))
        .route("/v1/environments", post(environments))
        .route("/v1/databases/{owner}", get(databases))
        .route("/v1/probe", post(probe))
        .route("/v1/missing/{scope}", post(missing))
        .route("/v1/blob/{scope}/{sha}", put(upload))
        .route("/v1/run", post(start))
        .route("/v1/run/{run}", get(inspect).delete(cancel))
        .route("/v1/run/{run}/report/{sha}/{n}", get(report_part))
        .layer(DefaultBodyLimit::max(crate::MAX_FILE))
        .layer(middleware::from_fn_with_state(worker.clone(), check))
        .with_state(worker);
    let listener = TcpListener::bind("127.0.0.1:4101").await?;
    eprintln!("dt-worker listening on 127.0.0.1:4101");
    #[cfg(unix)]
    if !host {
        runtime::web_gateway(&home).await?;
    }
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn build() -> Build {
        Build {
            lease: None,
            repository: None,
            database: None,
            database_context: None,
            lane: None,
            generation: 1,
            run: crate::nonce(),
            scope: crate::nonce(),
            revision: None,
            files: vec![crate::File {
                path: "build.gradle".into(),
                sha: digest("test"),
                size: 4,
                executable: false,
            }],
            tool: Tool::Gradle,
            module: ".".into(),
            selectors: vec!["com.example.OrderTest".into()],
            expires: now() + 60,
            routes: vec![],
            postgres: false,
            use_image_tool: false,
            gradle_build_cache: false,
            resolve_dependencies: false,
            bindings: Default::default(),
        }
    }

    #[test]
    fn network_postgres_requires_context_and_both_resource_reservations() {
        let mut b = build();
        b.routes.push(crate::Grant {
            network: true,
            host: String::new(),
            port: 0,
            capability: crate::nonce(),
        });
        b.resolve_dependencies = true;
        b.postgres = true;
        b.lane = Some(crate::admission::Lane {
            principal: crate::nonce(),
            story: crate::nonce(),
        });
        assert!(validate(&b, false).is_err());
        b.database = Some(serde_json::from_str(r#"{"mode":"fresh"}"#).unwrap());
        assert!(validate(&b, false).is_err());
        b.database_context = Some(crate::nonce());
        validate(&b, false).unwrap();
        assert!(validate(&b, true).is_err());
        assert_eq!(Resources::routed(true, 1, true), Resources::build(true, 2));
        b.routes[0].network = false;
        b.routes[0].host = "test.invalid".into();
        b.routes[0].port = 443;
        assert!(validate(&b, false).is_err());
        b.routes.clear();
        b.resolve_dependencies = false;
        assert!(validate(&b, false).is_err());
        b.database_context = None;
        validate(&b, false).unwrap();
    }

    #[tokio::test]
    async fn cancellation_and_duplicate_admission_are_durable() {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir(home.path().join("runs")).unwrap();
        let w = Worker {
            engine: None,
            leases: None,
            journal: Journal::open(home.path()).unwrap(),
            home: home.path().to_owned(),
            capacity: Scheduler::new(Resources::slots(1)),
            key: crate::nonce(),
            host: true,
            active: Default::default(),
            pending: Default::default(),
        };
        let hold = w.capacity.recover(Resources::build(false, 0));
        let request = build();
        let run = request.run.clone();
        let accepted = w.start(request.clone()).unwrap();
        assert_eq!(accepted.state, "queued");
        let duplicate = w.start(request.clone()).unwrap();
        assert_eq!(accepted.manifest, duplicate.manifest);
        let mut other = request.clone();
        other.module = "another".into();
        assert!(w.start(other.clone()).is_err());
        other.run = crate::nonce();
        assert!(w.start(other.clone()).is_err());
        assert_eq!(w.active.lock().unwrap().len(), 1);
        w.active.lock().unwrap().get(&run).unwrap().stop.cancel();
        tokio::time::timeout(Duration::from_secs(2), async {
            while !w.active.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        drop(hold);
        assert_eq!(w.get(&run).unwrap().state, "cancelled");
        assert_eq!(w.start(request).unwrap().state, "cancelled");
        assert!(!w.home.join("work").exists());
        let run = crate::nonce();
        w.journal.accept(&run, &accepted, now() + 60, 2).unwrap();
        w.journal.running(&run).unwrap();
        let interrupted = w.get(&run).unwrap();
        let dir = w.home.join("work").join(&run);
        fs::create_dir_all(&dir).unwrap();
        w.pending.lock().unwrap().insert(
            run.clone(),
            Pending {
                _pin: None,
                scope: interrupted.scope.clone(),
                _reservation: w.capacity.recover(Resources::build(false, 0)),
            },
        );
        assert!(w.start(other).is_err());
        w.reconcile(&run, interrupted).await.unwrap();
        assert!(!dir.exists());
        assert_eq!(w.get(&run).unwrap().state, "interrupted");
        assert!(w.pending.lock().unwrap().is_empty());
    }
    #[test]
    fn host_profiles_cannot_open_routes_or_accept_flags() {
        let mut b = build();
        assert!(validate(&b, true).is_ok());
        b.routes.push(crate::Grant {
            network: false,
            host: "orders.dev.example".into(),
            port: 443,
            capability: crate::nonce(),
        });
        assert!(validate(&b, true).is_err());
        assert!(validate(&b, false).is_ok());
        b.selectors = vec!["--init-script".into()];
        assert!(validate(&b, false).is_err());
        b.selectors.clear();
        b.routes.clear();
        b.resolve_dependencies = true;
        assert!(validate(&b, false).is_err());
    }
}
