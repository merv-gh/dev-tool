use crate::{
    Api, Build, Status, Tool,
    admission::{Lane, Resources, Scheduler, Snapshot},
    artifacts, auth,
    broker::{Broker, Route},
    digest,
    dispatch::Dispatches,
    id, nonce, now, save, token,
};
use anyhow::{Context, Result, bail, ensure};
use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{Path, Request, State},
    http::{HeaderMap, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use futures_util::{StreamExt, TryStreamExt, stream};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::PathBuf,
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, process::Command};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestPlan {
    lease: Option<crate::leases::Reference>,
    repository: Option<crate::repository::Repository>,
    database: Option<crate::database::Choice>,
    lane: Option<Lane>,
    job: Option<crate::jobs::Binding>,
    run: String,
    scope: String,
    root: PathBuf,
    target: String,
    worker: String,
    tool: Tool,
    module: String,
    selectors: Vec<String>,
    timeout_ms: u64,
    bindings: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Probe {
    database_owner: Option<String>,
    target: String,
    worker: String,
    tool: Tool,
    bindings: BTreeMap<String, String>,
}

fn env_stamp(home: &std::path::Path) -> std::io::Result<Option<String>> {
    match fs::read(home.join(".env")) {
        Ok(b) => Ok(Some(digest(b))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
#[derive(Clone)]
struct Coordinator {
    peer: Option<peers::Peer>,
    client: Client,
    home: PathBuf,
    key: String,
    internal: String,
    backend: String,
    worker: String,
    config: Arc<Value>,
    env_stamp: Option<String>,
    connection: Option<(PathBuf, String)>,
    broker: Broker,
    base: String,
    capacity: Scheduler,
    journal: Dispatches,
    transfers: Arc<[tokio::sync::Mutex<()>; 8]>,
    local: bool,
}
impl Coordinator {
    // Reconcile the original run ID. This loop cannot submit work or mint
    // a new route. Cancellation survives both coordinator and tunnel loss.
    async fn reconcile(&self) -> Result<()> {
        let pending = self.journal.pending(&self.worker)?;
        stream::iter(pending)
            .for_each_concurrent(4, |p| async move {
                let _ = self.status(&p.run, &p.scope, p.cancel, Some(p.after)).await;
            })
            .await;
        Ok(())
    }
    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let (base, key) = match &self.peer {
            Some(peer) => peer.endpoint(),
            None => (self.base.clone(), self.key.clone()),
        };
        self.client
            .request(method, format!("{base}/v1/{path}"))
            .bearer_auth(key)
            .timeout(Duration::from_secs(30))
    }
    fn unchanged(&self) -> bool {
        if let Some((path, expected)) = &self.connection {
            // The authenticated connection is fixed for this process. The
            // application reloads its own config and environment files.
            return fs::read(path).is_ok_and(|bytes| digest(bytes) == *expected);
        }
        if env_stamp(&self.home).ok().as_ref() != Some(&self.env_stamp) {
            return false;
        }
        fs::read(self.home.join("config.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .as_ref()
            == Some(&self.config)
    }
    fn routes(
        &self,
        name: &str,
        worker: &str,
        bindings: &BTreeMap<String, String>,
    ) -> Result<Vec<(String, Route)>> {
        if let Some(peer) = &self.peer {
            ensure!(
                worker == self.worker && bindings.is_empty(),
                "invalid personal build"
            );
            return peer.routes(worker, name);
        }
        let target = &self.config["tests"]["targets"][name];
        ensure!(
            worker == self.worker && target["worker"] == worker && target["reviewed"] == true,
            "target no longer approved"
        );
        ensure!(
            target["gradleBuildCache"].is_null()
                || target["gradleBuildCache"].is_boolean()
                    && (target["gradleBuildCache"] != true || target["kind"] == "local"),
            "Gradle build cache requires a local target"
        );
        let mut out = vec![];
        if let Some(keys) = target.get("routes") {
            let keys = keys.as_array().context("invalid routes")?;
            ensure!(keys.len() <= 8, "route limit exceeded");
            let mut names = HashSet::new();
            for k in keys {
                ensure!(
                    !self.local
                        && target["kind"] == "live-dev"
                        && target["allowLive"] == true
                        && target["effects"] == "read-only",
                    "live route unavailable"
                );
                let r: Route = serde_json::from_value(
                    self.config["execution"]["routes"][k.as_str().context("route id")?].clone(),
                )?;
                if r.network {
                    ensure!(
                        keys.len() == 1 && target["postgres"] != true && bindings.is_empty(),
                        "a laptop network must be the sole route and cannot accept injected bindings"
                    );
                }
                ensure!(
                    r.worker == self.worker
                        && target["environment"] == r.environment
                        && names.insert(r.host.to_lowercase()),
                    "route ownership or alias conflict"
                );
                ensure!(
                    target["dependencies"]
                        .as_array()
                        .context("dependencies required")?
                        .iter()
                        .any(|d| d["id"] == r.dependency
                            && d["environment"] == r.environment
                            && d["kind"] == if r.network { "vpn-network" } else { "https" }
                            && d["access"] == "read-only"),
                    "route requires a matching reviewed dependency"
                );
                out.push((k.as_str().context("route id")?.to_owned(), r))
            }
        }
        ensure!(
            (target["kind"] == "local" && out.is_empty())
                || (target["kind"] == "live-dev" && !out.is_empty()),
            "incomplete target"
        );
        for v in bindings.values() {
            let url = reqwest::Url::parse(v)?;
            ensure!(
                url.scheme() == "https"
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
                    && out
                        .iter()
                        .any(|(_, r)| Some(r.host.as_str()) == url.host_str()
                            && Some(r.port) == url.port_or_known_default()),
                "URL must reference an approved route"
            );
        }
        Ok(out)
    }
    // A caller may combine its existing paired network and scratch grants
    // only on explicit request. No new destination or database is implicit.
    fn database_context(
        &self,
        name: &str,
        routes: &[(String, Route)],
        requested: bool,
    ) -> Result<Option<String>> {
        if !requested || routes.is_empty() {
            return Ok(None);
        }
        let network = &self.config["tests"]["targets"][name];
        let pg = &self.config["tests"]["targets"]["lab-pg"];
        let grants_ui = |target: &Value| {
            target["principals"]
                .as_array()
                .is_some_and(|p| p.iter().any(|id| id == "lab-ui"))
        };
        ensure!(
            matches!(name, "lab-executor" | "lab-vpn")
                && self.worker == "lab"
                && !self.local
                && routes.len() == 1
                && routes[0].1.network
                && network["postgres"] != true
                && grants_ui(network)
                && grants_ui(pg)
                && pg["postgres"] == true
                && pg["resolveDependencies"] != true
                && self.routes("lab-pg", "lab", &BTreeMap::new())?.is_empty(),
            "network database requires reviewed lab-pg and laptop network targets"
        );
        Ok(Some(digest(serde_json::to_vec(&(
            name,
            &routes[0].1.environment,
        ))?)))
    }
    fn lease_targets(&self) -> Result<()> {
        ensure!(
            !self.local && self.worker == "lab" && self.unchanged(),
            "unchanged paired lab worker required"
        );
        for (name, pg) in [("lab-pg", true), ("lab-offline", false)] {
            let target = &self.config["tests"]["targets"][name];
            ensure!(
                self.routes(name, "lab", &BTreeMap::new())?.is_empty()
                    && (target["postgres"] == true) == pg
                    && target["resolveDependencies"] != true,
                "reviewed lab-pg and lab-offline targets required"
            );
        }
        Ok(())
    }
    async fn dispatch(&self, q: RequestPlan, generation: u64) -> Result<Value> {
        ensure!(
            id(&q.run) && id(&q.scope) && self.unchanged(),
            "invalid dispatch or changed config, restart dt"
        );
        let lane = q.lane.clone().unwrap_or_default();
        let mut permit = self.capacity.submit(
            lane,
            Resources::build(false, 0),
            q.selectors.iter().map(String::len).sum::<usize>()
                + q.bindings
                    .iter()
                    .map(|(k, v)| k.len() + v.len())
                    .sum::<usize>(),
        )?;
        {
            let deadline = tokio::time::sleep(Duration::from_secs(30));
            tokio::pin!(deadline);
            let mut check = tokio::time::interval(Duration::from_millis(250));
            let waiting = permit.wait();
            tokio::pin!(waiting);
            loop {
                tokio::select! {
                    result=&mut waiting=>{result?;break;}
                    _=&mut deadline=>bail!("worker submission capacity reached"),
                    _=check.tick()=>ensure!(!self.journal.record(&q.run,&q.scope,&q.worker,false)?.cancel,"dispatch cancelled"),
                }
            }
        }
        ensure!(
            !self
                .journal
                .record(&q.run, &q.scope, &q.worker, false)?
                .cancel,
            "dispatch cancelled"
        );
        let routes = self.routes(&q.target, &q.worker, &q.bindings)?;
        let database_context = self.database_context(&q.target, &routes, q.database.is_some())?;
        let postgres = database_context.is_some()
            || self.config["tests"]["targets"][&q.target]["postgres"] == true;
        let info: Value = self
            .request(Method::GET, "info")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        ensure!(
            info["protocol"] == "dt.worker/v1"
                && info["host"] == self.local
                && info["generationFence"] == true
                && info["reportParts"] == true
                && (self.config["tests"]["targets"][&q.target]["gradleBuildCache"] != true
                    || info["gradleBuildCache"] == true),
            "worker version or isolation mismatch"
        );
        if let Some(binding) = &q.lease {
            binding.validate()?;
            self.lease_targets()?;
            ensure!(
                info["serviceLeases"] == true && info.get("admission").is_some(),
                "update the Linux worker for service environments"
            );
            ensure!(
                q.target == "lab-offline"
                    && q.lane.is_some()
                    && q.database.is_none()
                    && q.bindings.is_empty(),
                "use service_lease with lab-offline only"
            );
        }
        if let Some(repo) = &q.repository {
            let target = &self.config["tests"]["targets"][&q.target];
            ensure!(
                info["gradleRepository"] == true,
                "update the Linux worker to use laptop Gradle repository settings"
            );
            ensure!(
                !self.local
                    && target["resolveDependencies"] == true
                    && (target["gradleRepository"] == true
                        || q.target == "lab-vpn" && target.get("gradleRepository").is_none()),
                "Gradle repository disabled on target"
            );
            repo.validate(q.tool, routes.len() == 1 && routes[0].1.network)?;
        }
        if let Some(choice) = &q.database {
            choice.validate()?;
            ensure!(
                info["postgresSnapshots"] == true && info.get("admission").is_some(),
                "update the PC worker for PostgreSQL snapshots"
            );
            ensure!(
                postgres
                    && !self.local
                    && (routes.is_empty() || database_context.is_some())
                    && q.lane.is_some()
                    && q.bindings.is_empty(),
                "database choice requires isolated PostgreSQL"
            );
            let policy = if database_context.is_some() {
                ensure!(
                    info["networkPostgres"] == true,
                    "update the Linux worker for PostgreSQL with laptop routing"
                );
                "lab-pg"
            } else {
                &q.target
            };
            if let Some(modes) = self.config["tests"]["targets"][policy].get("postgresModes") {
                ensure!(
                    modes
                        .as_array()
                        .is_some_and(|a| a.contains(&json!(choice.mode))),
                    "PostgreSQL mode disabled on this target"
                );
            }
        }
        if routes.iter().any(|(_, r)| r.network) {
            ensure!(
                info["laptopNetwork"] == true,
                "update the Linux worker and install the network helper"
            );
        }
        let lane = if let Some(admission) = info.get("admission") {
            let limits: Snapshot = serde_json::from_value(admission.clone())?;
            let requested = Resources::routed(postgres, routes.len(), database_context.is_some());
            ensure!(
                requested.fits(limits.total),
                "worker capacity exceeded: need {} MiB and {} milli-CPUs, limit {} MiB and {} milli-CPUs",
                requested.memory_mib,
                requested.cpu_millis,
                limits.total.memory_mib,
                limits.total.cpu_millis
            );
            q.lane
        } else {
            None
        };
        let root = q.root.canonicalize()?;
        let source = root.clone();
        let (revision, files) =
            tokio::task::spawn_blocking(move || artifacts::snapshot(&source)).await??;
        let hashes: HashSet<_> = files.iter().map(|f| &f.sha).collect();
        let missing: HashSet<String> = self
            .request(Method::POST, &format!("missing/{}", q.scope))
            .json(&hashes)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let upload: BTreeMap<_, _> = files
            .iter()
            .filter(|f| missing.contains(&f.sha))
            .map(|f| (f.sha.clone(), f.path.clone()))
            .collect();
        let count = upload.len();
        let scope = &q.scope;
        stream::iter(upload.into_iter().map(Ok::<_, anyhow::Error>))
            .try_for_each_concurrent(4, |(sha, path)| {
                let root = root.clone();
                async move {
                    let b = tokio::task::spawn_blocking(move || artifacts::read(&root, &path))
                        .await??;
                    ensure!(digest(&b) == sha, "source changed during upload");
                    self.request(Method::PUT, &format!("blob/{scope}/{sha}"))
                        .body(b)
                        .send()
                        .await?
                        .error_for_status()?;
                    Ok(())
                }
            })
            .await?;
        let total = files.len();
        let ttl = q.timeout_ms.div_ceil(1000).clamp(1, 3600);
        let downloading = self.peer.is_some() && !routes.is_empty();
        let mut grants = vec![];
        for (name, r) in routes {
            let audit = crate::broker::audit::Audit::begin(self.journal.clone(), &q.run, &name)?;
            grants.push(self.broker.issue(&q.run, r, ttl, audit).await?)
        }
        let run = q.run.clone();
        let b = Build {
            lease: q.lease,
            repository: q.repository,
            database: q.database,
            database_context,
            lane,
            generation,
            run: run.clone(),
            scope: q.scope,
            files,
            revision,
            tool: q.tool,
            module: q.module,
            selectors: q.selectors,
            expires: now() + ttl,
            routes: grants,
            postgres,
            gradle_build_cache: q.tool == Tool::Gradle
                && self.config["tests"]["targets"][&q.target]["gradleBuildCache"] == true,
            use_image_tool: self.config["tests"]["targets"][&q.target]["useImageTool"] == true,
            resolve_dependencies: downloading
                || self.config["tests"]["targets"][&q.target]["resolveDependencies"] == true,
            bindings: q.bindings,
        };
        let manifest = digest(serde_json::to_vec(&b)?);
        let mut record = json!({"run":run,"scope":b.scope,"worker":q.worker,"manifest":manifest,"expires":b.expires,"target":q.target,"files":total,"revision":b.revision,"uploaded":count,"generation":generation});
        let file = self
            .peer
            .as_ref()
            .map(|p| p.receipts.clone())
            .unwrap_or_else(|| self.home.join("cache/native-runs"))
            .join(&run);
        ensure!(
            !file.exists() && self.unchanged(),
            "duplicate run or changed configuration"
        );
        // Preserve the export format for operators. The WAL is authoritative.
        save(&file, &record)?;
        self.journal
            .prepare(&run, &manifest, b.expires, total, count)?;
        let result = self.request(Method::POST, "run").json(&b).send().await;
        let mut ack = false;
        if let Ok(r) = result {
            if r.status().is_client_error() {
                self.journal.rejected(&run)?;
                bail!("worker refused dispatch ({})", r.status())
            }
            if r.status().is_success()
                && let Ok(s) = r.json::<Status>().await
                && s.manifest == manifest
                && s.scope == b.scope
                && !s.terminal()
            {
                self.journal.observe(&run, &s)?;
                ack = true;
            }
        }
        // A missing reply is ambiguous. Return the original ID to the observer
        // and poll it. Never replay a POST or silently launch another job.
        record["acknowledged"] = json!(ack);
        let owner = self.clone();
        let end = b.expires.saturating_add(30);
        tokio::spawn(async move {
            let _hold = permit;
            while now() < end {
                let Ok(s) = owner.journal.record(&run, &b.scope, &owner.worker, false) else {
                    break;
                };
                if !matches!(s.state.as_str(), "unknown" | "queued" | "running") {
                    break;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            owner.broker.revoke(Some(&run), "dispatch_closed");
        });
        Ok(record)
    }
    // Independent of build admission. Bound parallel readers and coalesce
    // overlapping reconnects for the same run without locking control RPCs.
    async fn receive(&self, run: &str, scope: &str, manifest: &str, after: u64) -> Result<Status> {
        let shard = usize::from_str_radix(&run[..2], 16)? % self.transfers.len();
        let _guard = self.transfers[shard].lock().await;
        let (mut s, ready) = self
            .journal
            .receipt(run, scope, &self.worker, manifest)?
            .context("missing terminal receipt")?;
        let meta = s.artifact.clone().context("missing report manifest")?;
        meta.validate()?;
        let mut data = Vec::with_capacity(meta.bytes);
        for n in 0..meta.parts.len() {
            let journal = self.journal.clone();
            let key = run.to_owned();
            let m = meta.clone();
            if let Some(part) =
                tokio::task::spawn_blocking(move || journal.part(&key, &m, n)).await??
            {
                data.extend(part);
                continue;
            }
            ensure!(!ready, "incomplete cached report");
            let path = format!("run/{run}/report/{}/{n}", meta.sha256);
            let mut r = self
                .request(Method::GET, &path)
                .header("if-match", format!("\"{manifest}\""))
                .timeout(Duration::from_secs(8))
                .send()
                .await?
                .error_for_status()?;
            let expected = meta.length(n)?;
            let mut part = Vec::with_capacity(expected);
            while let Some(b) = r.chunk().await? {
                ensure!(part.len() + b.len() <= expected, "excessive report part");
                part.extend_from_slice(&b);
            }
            let journal = self.journal.clone();
            let key = run.to_owned();
            let m = meta.clone();
            data.extend(
                tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
                    journal.save_part(&key, &m, n, &part)?;
                    Ok(part)
                })
                .await??,
            );
        }
        let journal = self.journal.clone();
        let key = run.to_owned();
        s.reports = tokio::task::spawn_blocking(move || -> Result<Vec<String>> {
            let reports = meta.unpack(&data)?;
            if !ready {
                journal.ready(&key)?;
            }
            Ok(reports)
        })
        .await??;
        s.events.retain(|e| e.seq > after);
        s.cached = ready;
        Ok(s)
    }

    async fn status(
        &self,
        run: &str,
        scope: &str,
        cancel: bool,
        after: Option<u64>,
    ) -> Result<Status> {
        ensure!(id(run) && id(scope), "invalid run");
        let record = self.journal.record(run, scope, &self.worker, cancel)?;
        if cancel {
            self.broker.revoke(Some(run), "cancel_requested");
        }
        if record.state == "cancelled" && record.manifest.is_empty() {
            return Ok(Status {
                state: "cancelled".into(),
                message: "Cancelled before dispatch".into(),
                ..Default::default()
            });
        }
        if record.state == "staging" {
            return Ok(Status {
                state: if record.cancel {
                    "cancelling"
                } else {
                    "staging"
                }
                .into(),
                ..Default::default()
            });
        }
        ensure!(
            !matches!(record.state.as_str(), "aborted" | "rejected") && !record.manifest.is_empty(),
            "run was not dispatched"
        );
        let after = after.unwrap_or(0);
        if !matches!(
            record.state.as_str(),
            "queued" | "running" | "unknown" | "legacy"
        ) && self
            .journal
            .receipt(run, scope, &self.worker, &record.manifest)?
            .is_some()
        {
            return self.receive(run, scope, &record.manifest, after).await;
        }
        let path = format!("run/{run}");
        let deliver_cancel = cancel
            && record.cancel
            && matches!(
                record.state.as_str(),
                "unknown" | "queued" | "running" | "legacy"
            );
        let mut request = if deliver_cancel {
            self.request(Method::DELETE, &path)
                .header("if-match", format!("\"{}\"", record.manifest))
        } else {
            self.request(Method::GET, &format!("{path}?after=0&chunks=true"))
        };
        request = request.timeout(Duration::from_secs(8));
        // The journal committed the intent before the request. A transient
        // failure leaves it pending for reconciliation, never confirmed.
        let pending = || Status {
            state: "cancelling".into(),
            message: "Cancellation recorded on coordinator, awaiting worker confirmation".into(),
            ..Default::default()
        };
        let r = match request.send().await {
            Err(_) if deliver_cancel => return Ok(pending()),
            result => result?,
        };
        if r.status() == StatusCode::NOT_FOUND
            && matches!(record.state.as_str(), "unknown" | "legacy")
            && record.expires.saturating_add(30) < now()
        {
            self.journal.rejected(run)?;
            bail!("expired dispatch was never accepted by the worker");
        }
        if deliver_cancel
            && (r.status().is_server_error()
                || (r.status() == StatusCode::NOT_FOUND && record.state == "unknown"))
        {
            return Ok(pending());
        }
        let mut s: Status = r.error_for_status()?.json().await?;
        ensure!(
            s.manifest == record.manifest
                && (s.scope == scope || (record.imported && s.scope.is_empty())),
            "mismatched remote result"
        );
        if s.terminal() {
            self.broker.revoke(Some(run), "worker_terminal");
        }
        if record.imported && s.scope.is_empty() {
            s.scope = scope.to_owned();
        }
        self.journal.observe(run, &s)?;
        if s.terminal() && !s.cleanup_pending && s.artifact.is_some() {
            return self.receive(run, scope, &record.manifest, after).await;
        }
        s.events.retain(|e| e.seq > after);
        Ok(s)
    }
}

async fn semantic(State(c): State<Coordinator>, req: Request) -> Response {
    if c.local || !c.unchanged() || c.config["execution"]["workers"][&c.worker]["semantic"] == false
    {
        return crate::semantic::unavailable();
    }
    crate::semantic::forward(
        req,
        "/semantic",
        &c.client,
        &format!("{}/v1/semantic", c.base),
        &c.key,
    )
    .await
}

async fn configuration(State(c): State<Coordinator>) -> Json<Value> {
    Json(json!({"current": c.unchanged()}))
}

async fn probe(State(c): State<Coordinator>, Json(q): Json<Probe>) -> Api<Value> {
    let result = async {
        ensure!(c.unchanged(), "changed configuration, restart dt");
        let routes = c.routes(&q.target, &q.worker, &q.bindings)?;
        let context=c.database_context(&q.target,&routes,q.database_owner.is_some())?;
        let pg = context.is_some() || c.config["tests"]["targets"][&q.target]["postgres"] == true;
        ensure!(!pg || !c.local, "host mode cannot run PostgreSQL");
        for (_, r) in &routes {
            r.preflight().await?;
        }
        let info: Value = c
            .request(Method::POST, "probe")
            .json(&crate::Requirements {
                tool: q.tool,
                network:routes.iter().any(|(_,r)|r.network),
                postgres: pg,
                relay: !routes.is_empty(),
            })
            .send()
            .await
            .context("worker unavailable, check SSH and service")?
            .error_for_status()?
            .json()
            .await?;
        ensure!(
            info["protocol"] == "dt.worker/v1"
                && (!routes.iter().any(|(_,r)|r.network)||info["laptopNetwork"]==true)
                && info["host"] == c.local
                && info["generationFence"] == true
                && info["reportParts"] == true
                && (c.config["tests"]["targets"][&q.target]["gradleBuildCache"] != true
                    || info["gradleBuildCache"] == true),
            "worker version or isolation mismatch"
        );
        let mut result=json!({"target":q.target, "worker":q.worker,"profile":q.tool,
            "testcontainers":info["testcontainers"]==true,"ready":info["ready"],"missing":info["missing"],"slots":info["slots"],
            "checkedRoutes":routes.len(),"connectedToDependencies":false});
        if routes.iter().any(|(_,r)|r.network) && q.tool==Tool::Gradle{
            result["gradleRepositorySupported"]=json!(info["gradleRepository"]==true);
        }
        if routes.iter().any(|(_,r)|r.network) {
            result["networkPostgres"]=json!(info["networkPostgres"]==true
                && c.database_context(&q.target,&routes,true).is_ok());
        }
        if pg {
            result["postgresSnapshots"]=json!(info["postgresSnapshots"]==true);
        }
        if let Some(owner)=q.database_owner {
            ensure!(pg && (routes.is_empty() || context.is_some() && info["networkPostgres"]==true) && id(&owner) && info["postgresSnapshots"]==true,"probe a PostgreSQL target with an updated worker");
            let owner=crate::database::contextual_owner(owner,context.as_deref())?;
            result["databases"]=c.request(Method::GET,&format!("databases/{owner}")).send().await?.error_for_status()?.json().await?;
        }
        if let Some(admission)=info.get("admission") {
            let limits:Snapshot=serde_json::from_value(admission.clone())?;
            let requested=Resources::routed(pg,routes.len(),context.is_some());
            let requested=if info["testcontainers"]==true {
                crate::testcontainers::reserve(q.tool,requested,limits.total).unwrap_or(requested)
            } else { requested };
            let fits=requested.fits(limits.total);
            result["admission"]=json!({"requested":requested,"total":limits.total,"free":limits.free,"queued":limits.queued,"fits":fits});
            if !fits{result["ready"]=json!(false);}
        }
        Ok::<_,anyhow::Error>(result)
    }
    .await;
    Ok(Json(result?))
}

async fn environment(
    State(c): State<Coordinator>,
    Json(q): Json<crate::leases::Request>,
) -> Api<Value> {
    let result = async {
        c.lease_targets()?;
        ensure!(id(&q.owner), "invalid owner");
        let response = c
            .request(Method::POST, "environments")
            .json(&q)
            .send()
            .await
            .context("worker unavailable, check SSH")?;
        if response.status() == StatusCode::NOT_FOUND {
            bail!("update the Linux worker to support service environments")
        }
        if !response.status().is_success() {
            let reason = response.text().await.unwrap_or_default();
            bail!(
                "worker refused environment request: {}",
                reason.chars().take(240).collect::<String>()
            )
        }
        Ok::<Value, anyhow::Error>(response.json().await?)
    }
    .await;
    Ok(Json(result?))
}
async fn start(State(c): State<Coordinator>, Json(q): Json<RequestPlan>) -> Api<Value> {
    let run = q.run.clone();
    ensure_worker(&c, &q)?;
    let generation = c
        .journal
        .reserve(&run, &q.scope, &q.target, &c.worker, q.job.as_ref())?;
    let result = tokio::spawn(async move {
        let result = c.dispatch(q, generation).await;
        if result.is_err() {
            c.broker.revoke(Some(&run), "dispatch_failed");
            c.journal.abort_stage(&run)?;
        }
        result
    })
    .await
    .map_err(anyhow::Error::from)??;
    Ok(Json(result))
}
fn ensure_worker(c: &Coordinator, q: &RequestPlan) -> Result<()> {
    ensure!(q.worker == c.worker, "unknown worker");
    if let Some(lane) = &q.lane {
        lane.validate()?;
        ensure!(
            q.job.as_ref().is_none_or(|job| job.owner == lane.story),
            "scheduling scope mismatch"
        );
    }
    ensure!(
        q.job.as_ref().is_none_or(|job| job.profile == q.tool),
        "job profile mismatch"
    );
    Ok(())
}
async fn history(State(c): State<Coordinator>, Path(scope): Path<String>) -> Api<Value> {
    Ok(Json(c.journal.history(&scope, &c.worker)?))
}
#[derive(Deserialize)]
struct EventsQuery {
    profile: Option<Tool>,
    after: Option<u64>,
}
async fn status(
    State(c): State<Coordinator>,
    axum::extract::Query(query): axum::extract::Query<EventsQuery>,
    Path((scope, run)): Path<(String, String)>,
    method: Method,
) -> Api<Value> {
    let mut s = c
        .status(&run, &scope, method == Method::DELETE, query.after)
        .await?;
    if let Some(profile) = query.profile
        && matches!(s.state.as_str(), "finished" | "timeout")
    {
        // Parsing is downstream of transfer and hash verification. Return a
        // terminal error for malformed evidence rather than retrying the run.
        return Ok(Json(
            tokio::task::spawn_blocking(move || {
                let cases = crate::reports::parse(&s, profile);
                s.reports.clear();
                let mut view = json!(s);
                match cases {
                    Ok(cases) => view["cases"] = Value::Array(cases),
                    Err(e) => {
                        view["state"] = json!("failed");
                        view["message"] = json!(format!("Invalid worker evidence: {e}"));
                    }
                }
                view
            })
            .await
            .map_err(anyhow::Error::from)?,
        ));
    }
    Ok(Json(json!(s)))
}

async fn job_binding(
    State(c): State<Coordinator>,
    Path((owner, job)): Path<(String, String)>,
) -> Api<Value> {
    Ok(Json(
        c.journal
            .job(&owner, &job, &c.worker)?
            .map_or(Value::Null, |j| j.binding()),
    ))
}

async fn control(
    c: &Coordinator,
    owner: &str,
    job: &str,
    scope: &str,
    method: Method,
) -> Result<crate::jobs::Job> {
    let lookup = || -> Result<crate::jobs::Job> {
        c.journal
            .job(owner, job, &c.worker)?
            .filter(|b| b.scope == scope)
            .context("unknown job in this scope")
    };
    let mut record = lookup()?;
    if method == Method::DELETE && record.cancellable() {
        c.status(&record.run, scope, true, None).await?;
        record = lookup()?;
    }
    Ok(record)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecutionPage {
    jobs: Vec<String>,
    limit: usize,
}

async fn executions(
    State(c): State<Coordinator>,
    Path(owner): Path<String>,
    Json(page): Json<ExecutionPage>,
) -> Api<Value> {
    let response = tokio::task::spawn_blocking(move || -> Result<Value> {
        let found = c.journal.jobs(&owner, &c.worker, page.limit, &page.jobs)?;
        let items: Vec<_> = found
            .records
            .into_iter()
            .map(|j| json!({"binding":j.binding(),"execution":j.execution()}))
            .collect();
        Ok(json!({"items":items, "retired":found.retired}))
    })
    .await
    .map_err(anyhow::Error::from)??;
    Ok(Json(response))
}

async fn execution(
    State(c): State<Coordinator>,
    Path((owner, job, scope)): Path<(String, String, String)>,
    method: Method,
) -> Api<Value> {
    Ok(Json(
        control(&c, &owner, &job, &scope, method).await?.execution(),
    ))
}

async fn native_job(
    State(c): State<Coordinator>,
    Path((owner, job, scope)): Path<(String, String, String)>,
    method: Method,
) -> Api<Value> {
    let record = control(&c, &owner, &job, &scope, method).await?;
    if !record.completed() {
        return Ok(Json(record.view(&job, None)));
    }
    // A ready receipt can be read offline. Reverify all parts before using
    // it, rather than trusting either the worker exit code or stale JS state.
    let s = c.receive(&record.run, &scope, &record.manifest, 0).await?;
    let profile = record.profile;
    let summary = tokio::task::spawn_blocking(move || crate::reports::summary(&s, profile))
        .await
        .map_err(anyhow::Error::from)?;
    match summary {
        Ok(summary) => Ok(Json(record.view(&job, Some(summary)))),
        Err(error) => {
            let mut v = record.view(&job, None);
            v["state"] = json!("failed");
            v["outcome"] = json!("failed");
            v["error"] = json!(format!("Invalid worker evidence: {error}"));
            Ok(Json(v))
        }
    }
}
async fn verify(
    State(c): State<Coordinator>,
    r: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    if !auth(r.headers(), &c.internal) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(next.run(r).await)
}

// The only forwarded HTTP surface. Preserve chat scope, never proxy admin,
// cookies, arbitrary paths or caller-provided identity and forwarding headers.
async fn gateway(
    State(c): State<Coordinator>,
    method: Method,
    uri: Uri,
    h: HeaderMap,
    body: Bytes,
) -> Result<Response, StatusCode> {
    let path = uri.path();
    let valid = match path {
        "/mcp" => matches!(method, Method::POST | Method::GET | Method::DELETE),
        "/openapi.json" => method == Method::GET,
        "/model/v1/models" => method == Method::GET && uri.query().is_none(),
        "/model/v1/chat/completions" => method == Method::POST && uri.query().is_none(),
        _ => {
            method == Method::POST
                && path
                    .strip_prefix("/api/tool/")
                    .or_else(|| path.strip_prefix("/oapi/"))
                    .is_some_and(|s| {
                        !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    })
        }
    };
    if !valid
        || h.contains_key("origin")
        || !h
            .get("authorization")
            .is_some_and(|v| v.as_bytes().starts_with(b"Bearer "))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut req = c
        .client
        .request(
            method,
            format!("{}{}", c.backend, uri.path_and_query().unwrap()),
        )
        .body(body);
    if path.starts_with("/model/v1/") {
        req = req.header("x-dt-paired-provider", "1");
    }
    for k in [
        "authorization",
        "content-type",
        "accept",
        "mcp-session-id",
        "mcp-protocol-version",
        "x-dt-story",
        "x-openwebui-chat-id",
        "x-openwebui-user-id",
        "x-chat-id",
        "traceparent",
    ] {
        if let Some(v) = h.get(k) {
            req = req.header(k, v)
        }
    }
    let res = req.send().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
    let mut out = Response::builder().status(res.status());
    for k in [
        "content-type",
        "mcp-session-id",
        "retry-after",
        "allow",
        "cache-control",
        "location",
        "content-disposition",
        "x-dt-context",
    ] {
        if let Some(v) = res.headers().get(k) {
            out = out.header(k, v)
        }
    }
    out.body(Body::from_stream(res.bytes_stream()))
        .map_err(|_| StatusCode::BAD_GATEWAY)
}

pub(crate) fn validate_alias(alias: &str) -> Result<()> {
    ensure!(
        !alias.is_empty()
            && !alias.starts_with('-')
            && alias
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid hostAlias"
    );
    Ok(())
}
pub(crate) fn worker_ssh(dest: &str) -> Result<(Command, &str)> {
    let (user, host) = dest
        .split_once('@')
        .map_or((None, dest), |(u, h)| (Some(u), h));
    let mut cmd = ssh(host)?;
    ensure!(
        host.as_bytes()[0].is_ascii_alphanumeric(),
        "invalid SSH host"
    );
    if let Some(user) = user {
        validate_alias(user)?;
        ensure!(
            user.as_bytes()[0].is_ascii_alphanumeric() || user.starts_with('_'),
            "invalid SSH user"
        );
        cmd.args(["-l", user]);
    }
    Ok((cmd, host))
}

fn ssh(alias: &str) -> Result<Command> {
    validate_alias(alias)?;
    let mut cmd = Command::new("ssh");
    if let Some(path) = env::var_os("DT_SSH_CONFIG") {
        cmd.arg("-F").arg(path);
    }
    cmd.kill_on_drop(true).stdin(Stdio::null()).args([
        "-T",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "BatchMode=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ForwardAgent=no",
        "-o",
        "ForwardX11=no",
        "-o",
        "ControlMaster=no",
        "-S",
        "none",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ServerAliveInterval=5",
        "-o",
        "ServerAliveCountMax=2",
    ]);
    Ok(cmd)
}
async fn tunnel(c: Coordinator, alias: String, login: Option<String>) -> Result<()> {
    let w = &c.config["execution"]["workers"][&c.worker];
    if w["startWorker"] == true {
        let status = ssh(&alias)?
            .arg(&alias)
            .arg("systemctl --user start dt-worker.service")
            .status()
            .await?;
        ensure!(status.success(), "worker service startup failed")
    }
    loop {
        let mut command = ssh(&alias)?;
        if let Some(user) = &login {
            command.args(["-l", user, "-L", "127.0.0.1:3000:127.0.0.1:3000"]);
        }
        let mut child = command
            .args([
                "-N",
                "-L",
                "127.0.0.1:14100:127.0.0.1:4101",
                "-R",
                "127.0.0.1:14000:127.0.0.1:4001",
                "-R",
                "127.0.0.1:14200:127.0.0.1:4201",
                &alias,
            ])
            .spawn()?;
        let exit = child.wait().await?;
        c.broker.revoke(None, "tunnel_lost");
        eprintln!("SSH closed ({exit}), retrying in five seconds");
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}
pub(crate) fn home() -> Result<PathBuf> {
    Ok(PathBuf::from(
        env::var("DT_HOME")
            .or_else(|_| env::var("DT_CONFIG_DIR"))
            .unwrap_or_else(|_| ".".into()),
    )
    .canonicalize()?)
}
// The launcher sends connection metadata and PC-issued credentials through
// stdin. Neither command arguments nor the application home contain keys.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Session {
    login: String,
    worker_token: String,
    ui_token: String,
    model_token: Option<String>,
    record: PathBuf,
    stamp: String,
    data: PathBuf,
    config: Value,
}

pub async fn connect() -> Result<()> {
    use std::io::Read;
    let mut bytes = vec![];
    std::io::stdin().take(262145).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 262144, "connection is too large");
    let session: Session = serde_json::from_slice(&bytes)
        .map_err(|_| anyhow::anyhow!("invalid connection from launcher"))?;
    ensure!(
        !session.login.is_empty()
            && !session.login.starts_with('-')
            && session
                .login
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            && id(&session.worker_token)
            && id(&session.ui_token)
            && session.worker_token != session.ui_token
            && session
                .model_token
                .as_ref()
                .is_none_or(|v| id(v) && v != &session.worker_token && v != &session.ui_token)
            && session.config["execution"]["workers"]["lab"]["transport"] == "openssh"
            && digest(fs::read(&session.record)?) == session.stamp,
        "invalid or stale SSH connection"
    );
    launch(Some(session)).await
}

mod peers;
pub(crate) use peers::attach;
fn internal_api(c: &Coordinator) -> Router {
    Router::new()
        .route("/semantic/{*operation}", get(semantic).post(semantic))
        .route("/build", post(start))
        .route("/dial", post(peers::dial))
        .route("/environment", post(environment))
        .route("/history/{scope}", get(history))
        .route("/job/{owner}/{job}", get(job_binding))
        .route("/executions/{owner}", post(executions))
        .route(
            "/execution/{owner}/{job}/{scope}",
            get(execution).delete(execution),
        )
        .route(
            "/job/{owner}/{job}/{scope}",
            get(native_job).delete(native_job),
        )
        .route("/configuration", get(configuration))
        .route("/probe", post(probe))
        .route("/run/{scope}/{run}", get(status).delete(status))
        .layer(middleware::from_fn_with_state(c.clone(), verify))
        .with_state(c.clone())
}

pub async fn up() -> Result<()> {
    launch(None).await
}

async fn launch(session: Option<Session>) -> Result<()> {
    let source = home()?;
    let home = match &session {
        Some(s) => s.data.canonicalize()?,
        None => source.clone(),
    };
    let binary = env::current_exe()?.parent().unwrap().to_path_buf();
    let bundle = binary.join("dist/dt.js");
    let script = if bundle.exists() {
        bundle
    } else {
        PathBuf::from("dist/dt.js").canonicalize()?
    };
    let port: u16 = env::var("DT_PORT")
        .unwrap_or_else(|_| "4000".into())
        .parse()?;
    let config: Value = if let Some(s) = &session {
        s.config.clone()
    } else {
        match fs::read(home.join("config.json")) {
            Ok(data) => serde_json::from_slice(&data)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
            Err(e) => return Err(e.into()),
        }
    };
    let catalog = crate::catalog::Service::new(&home, !config["execution"].is_null()).await?;
    if config["execution"].is_null() {
        ensure!(
            !config["tests"]["targets"]
                .as_object()
                .is_some_and(|targets| targets.values().any(|t| t.get("worker").is_some())),
            "native targets require execution.workers"
        );
        eprintln!("No execution section. Running local compatibility mode without forwarding.");
        let mut node = Command::new("node");
        catalog.configure(&mut node)?;
        let mut node = node
            .arg(script)
            .args(["serve", "--port", &port.to_string()])
            .env("DT_HOME", &home)
            .kill_on_drop(true)
            .spawn()?;
        tokio::select! {r=catalog.serve()=>r?,r=node.wait()=>{ensure!(r?.success(),"local server failed");},_=tokio::signal::ctrl_c()=>()}
        return Ok(());
    }
    let workers = config["execution"]["workers"]
        .as_object()
        .context("configure execution.workers")?;
    ensure!(workers.len() == 1, "configure exactly one worker");
    let (name, w) = workers.iter().next().unwrap();
    let local = w["transport"] == "trusted-local";
    ensure!(
        local || w["transport"] == "openssh",
        "unsupported transport"
    );
    let alias = w["hostAlias"].as_str().unwrap_or("").to_string();
    if !local {
        ssh(&alias)?;
    }
    let capacity = w["maxBuilds"].as_u64().unwrap_or(2);
    ensure!((1..=16).contains(&capacity), "invalid maxBuilds");
    let key = if let Some(s) = &session {
        s.worker_token.clone()
    } else if local {
        nonce()
    } else {
        let value = dotenvy::from_path_iter(home.join(".env"))
            .ok()
            .and_then(|it| {
                it.flatten()
                    .find(|(k, _)| k == "DT_WORKER_TOKEN")
                    .map(|(_, v)| v)
            });
        match value {
            Some(v) if v.len() >= 32 => v,
            _ => token()?,
        }
    };
    let receipts = home.join("cache/native-runs");
    Dispatches::private_dir(&receipts)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(receipts.join("lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock).context("another coordinator owns this home")?;
    let semantic_policy = if local || w["semantic"] == false {
        None
    } else if w["semantic"] == true {
        Some("paired")
    } else {
        Some("auto")
    };
    let c = Coordinator {
        peer: None,
        transfers: Default::default(),
        journal: Dispatches::open(&receipts)?,
        client: Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        home: home.clone(),
        key,
        internal: nonce(),
        backend: format!("http://127.0.0.1:{port}"),
        worker: name.clone(),
        config: Arc::new(config),
        env_stamp: if session.is_some() {
            None
        } else {
            env_stamp(&home)?
        },
        connection: session
            .as_ref()
            .map(|s| (s.record.clone(), s.stamp.clone())),
        broker: Broker::default(),
        base: format!("http://127.0.0.1:{}", if local { 4101 } else { 14100 }),
        capacity: Scheduler::new(Resources::slots(capacity as usize)),
        local,
    };

    let api = internal_api(&c);
    let internal = TcpListener::bind("127.0.0.1:0").await?;
    let addr = internal.local_addr()?;
    let ui = TcpListener::bind("127.0.0.1:4001").await?;
    let endpoint = Router::new().fallback(gateway).with_state(c.clone());
    let broker = TcpListener::bind("127.0.0.1:4201").await?;
    ensure!(port > 0 && port != 4001, "invalid compatibility port");
    let mut node = Command::new("node");
    catalog.configure(&mut node)?;
    #[cfg(windows)]
    if c.config["llm"]["pairedProvider"]["useLaptopModels"] == true
        && env::var_os("NODE_USE_SYSTEM_CA").is_none()
    {
        node.env("NODE_USE_SYSTEM_CA", "1");
    }
    node.env_remove("DT_NATIVE_SEMANTIC");
    if let Some(policy) = semantic_policy {
        node.env("DT_NATIVE_SEMANTIC", policy);
    }
    if session.is_some() {
        let root = script
            .parent()
            .and_then(|p| p.parent())
            .context("missing installation directory")?;
        node.arg(root.join("native/session.cjs"))
            .arg("--serve")
            .stdin(Stdio::piped());
    }
    let mut node = node
        .arg(script)
        .args(["serve", "--port", &port.to_string()])
        .env("DT_HOME", &source)
        .env("DT_SECURITY_PROFILE", "team")
        .env("DT_NATIVE_ADMISSION", "1")
        .env("DT_NATIVE_URL", format!("http://{addr}"))
        .env("DT_NATIVE_TOKEN", &c.internal)
        .env_remove("DT_WORKER_TOKEN")
        .kill_on_drop(true)
        .spawn()?;
    let mut login = None;
    if let Some(s) = session {
        use tokio::io::AsyncWriteExt;
        // Never forward the worker credential to the application.
        let payload =
            json!({"config":s.config,"data":s.data,"ui":s.ui_token,"model":s.model_token});
        node.stdin
            .take()
            .context("missing application pipe")?
            .write_all(&serde_json::to_vec(&payload)?)
            .await?;
        login = Some(s.login);
    }
    let connection = async {
        if local {
            let mut local_worker =
                Command::new(binary.join(format!("dt-worker{}", env::consts::EXE_SUFFIX)))
                    .arg("--trusted-host")
                    .env("DT_WORKER_TOKEN", &c.key)
                    .env("DT_WORKER_HOME", home.join("cache/native-worker"))
                    .kill_on_drop(true)
                    .spawn()?;
            bail!("development worker exited: {}", local_worker.wait().await?)
        } else {
            tunnel(c.clone(), alias, login).await
        }
    };
    eprintln!("dt native gateway 127.0.0.1:4001, compatibility server 127.0.0.1:{port}");
    let watch = async {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if !c.unchanged() {
                c.broker.revoke(None, "policy_changed")
            }
        }
    };
    let recover = async {
        loop {
            if let Err(e) = c.reconcile().await {
                eprintln!("cannot reconcile remote runs: {e}");
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    };
    tokio::select! {
     r=connection=>r,
     r=catalog.serve()=>Ok(r?),
     _=recover=>Ok(()),
     r=node.wait()=>bail!("compatibility server exited: {}",r?),
     r=axum::serve(internal,api)=>Ok(r?),
     r=axum::serve(ui,endpoint)=>Ok(r?),
     r=c.broker.clone().serve(broker)=>r,
     _=watch=>Ok(()),
     _=tokio::signal::ctrl_c()=>Ok(()),
    }
}

#[cfg(test)]
mod recovery {
    use super::*;
    use std::sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    };

    fn fixture(home: &std::path::Path, base: String, config: Value) -> Coordinator {
        let journal = Dispatches::open(&home.join("cache/native-runs")).unwrap();
        Coordinator {
            peer: None,
            transfers: Default::default(),
            client: Client::builder().no_proxy().build().unwrap(),
            home: home.into(),
            key: nonce(),
            internal: nonce(),
            backend: String::new(),
            worker: "lab".into(),
            config: Arc::new(config),
            env_stamp: None,
            connection: None,
            broker: Broker::default(),
            base,
            capacity: Scheduler::new(Resources::slots(2)),
            local: false,
            journal,
        }
    }

    #[test]
    fn database_context_requires_reviewed_offline_and_live_grants() {
        let home = tempfile::tempdir().unwrap();
        let config = json!({
            "tests":{"targets":{
                "lab-pg":{"worker":"lab","kind":"local","reviewed":true,"postgres":true,"principals":["lab-ui"]},
                "lab-executor":{"worker":"lab","kind":"live-dev","reviewed":true,"allowLive":true,"effects":"read-only",
                    "principals":["lab-ui"],"environment":"dev","routes":["vpn"],
                    "dependencies":[{"id":"test","environment":"dev","access":"read-only","kind":"vpn-network"}]}
            }},
            "execution":{"routes":{"vpn":{"worker":"lab","environment":"dev","dependency":"test",
                "network":true,"executorRouting":true,"allowedAddresses":[],"ttlSeconds":300}}}
        });
        let mut c = fixture(home.path(), String::new(), config);
        let routes = c.routes("lab-executor", "lab", &BTreeMap::new()).unwrap();
        let context =
            |c: &Coordinator, requested| c.database_context("lab-executor", &routes, requested);
        assert!(context(&c, true).unwrap().is_some());
        assert_eq!(context(&c, false).unwrap(), None);
        assert!(c.database_context("another", &routes, true).is_err());
        let original = c.config.clone();
        for change in ["reviewed", "postgres", "principals"] {
            c.config = original.clone();
            Arc::make_mut(&mut c.config)["tests"]["targets"]["lab-pg"][change] = json!(false);
            assert!(context(&c, true).is_err());
            assert_eq!(context(&c, false).unwrap(), None);
        }
    }

    #[tokio::test]
    async fn impossible_profile_is_rejected_before_touching_source() {
        let home = tempfile::tempdir().unwrap();
        let config = json!({"tests":{"targets":{"test":{"worker":"lab","reviewed":true,"kind":"local","postgres":true}}}});
        save(&home.path().join("config.json"), &config).unwrap();
        let snapshot = Scheduler::new(Resources::build(false, 0)).snapshot();
        let info = json!({"protocol":"dt.worker/v1","host":false,"generationFence":true,"reportParts":true,
            "ready":true,"missing":[],"slots":1,"admission":snapshot});
        let answer = move || {
            let v = info.clone();
            async move { Json(v) }
        };
        let api = Router::new()
            .route("/v1/info", get(answer.clone()))
            .route("/v1/probe", post(answer));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        let c = fixture(home.path(), base, config);
        let target = Probe {
            database_owner: None,
            target: "test".into(),
            worker: "lab".into(),
            tool: Tool::Node,
            bindings: Default::default(),
        };
        let result = probe(State(c.clone()), Json(target)).await.ok().unwrap().0;
        assert_eq!(result["ready"], false);
        assert_eq!(result["admission"]["fits"], false);
        let plan = RequestPlan {
            lease: None,
            repository: None,
            database: None,
            lane: None,
            job: None,
            run: nonce(),
            scope: nonce(),
            root: home.path().join("absent"),
            target: "test".into(),
            worker: "lab".into(),
            tool: Tool::Node,
            module: ".".into(),
            selectors: vec![],
            timeout_ms: 30000,
            bindings: Default::default(),
        };
        let failure = start(State(c.clone()), Json(plan)).await.err().unwrap();
        assert!(failure.0.to_string().contains("need 3584 MiB"));
        assert_eq!(c.capacity.snapshot().free.slots, 2);
        server.abort();
    }

    #[tokio::test]
    async fn corrupted_part_is_retried_after_restart_then_cached_offline() {
        use crate::{
            Transition,
            evidence::{Artifact, PART},
        };
        let dir = tempfile::tempdir().unwrap();
        let (run, scope, manifest) = (nonce(), nonce(), nonce());
        let reports = vec!["x".repeat(PART), "test evidence".into()];
        let (meta, data) = Artifact::pack(&reports).unwrap();
        assert_eq!(meta.parts.len(), 2);
        let receipt = Status {
            scope: scope.clone(),
            manifest: manifest.clone(),
            state: "finished".into(),
            artifact: Some(meta.clone()),
            code: Some(0),
            events: ["queued", "running", "finished"]
                .into_iter()
                .enumerate()
                .map(|(i, state)| Transition {
                    seq: i as u64 + 1,
                    state: state.into(),
                    at: now(),
                })
                .collect(),
            ..Default::default()
        };
        let observed = Arc::new(Mutex::new(Vec::new()));
        let requests = observed.clone();
        let tag = format!("\"{manifest}\"");
        let api =
            Router::new()
                .route("/v1/run/{run}", get(move || async move { Json(receipt) }))
                .route(
                    "/v1/run/{run}/report/{sha}/{n}",
                    get(
                        move |Path((_, sha, n)): Path<(String, String, usize)>,
                              headers: HeaderMap| async move {
                            assert_eq!(headers["if-match"], tag);
                            assert_eq!(sha, meta.sha256);
                            let mut log = requests.lock().unwrap();
                            log.push(n);
                            let mut bytes = data.chunks(PART).nth(n).unwrap().to_vec();
                            if log.len() == 2 {
                                bytes[0] ^= 1;
                            }
                            bytes
                        },
                    ),
                );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        let make = || fixture(dir.path(), base.clone(), json!({}));
        {
            let client = make();
            client
                .journal
                .reserve(&run, &scope, "test", "lab", None)
                .unwrap();
            client
                .journal
                .prepare(&run, &manifest, now() + 60, 1, 1)
                .unwrap();
            let failed = client
                .status(&run, &scope, false, None)
                .await
                .err()
                .unwrap();
            assert!(failed.to_string().contains("part integrity"), "{failed}");
            let history = client.journal.history(&scope, "lab").unwrap();
            assert_eq!(history["runs"][0]["reportState"], "receiving");
            assert_eq!(history["runs"][0]["active"], false);
            assert_eq!(client.journal.pending("lab").unwrap().len(), 1);
        }
        let client = make();
        client.reconcile().await.unwrap();
        assert_eq!(*observed.lock().unwrap(), [0, 1, 1]);
        assert!(client.journal.pending("lab").unwrap().is_empty());
        drop(client);
        server.abort();
        let _ = server.await;
        let offline = make();
        let result = offline.status(&run, &scope, false, Some(2)).await.unwrap();
        assert!(result.cached);
        assert_eq!(result.reports, reports);
        assert_eq!(result.events.len(), 1);
        assert_eq!(result.events[0].seq, 3);
        assert!(offline.status(&run, &nonce(), false, None).await.is_err());
        let db =
            rusqlite::Connection::open(dir.path().join("cache/native-runs/coordinator.sqlite"))
                .unwrap();
        db.execute(
            "UPDATE report_parts SET data=zeroblob(length(data)) WHERE part=1",
            [],
        )
        .unwrap();
        assert!(offline.status(&run, &scope, false, None).await.is_err());
    }

    #[tokio::test]
    async fn accepted_build_with_lost_reply_is_only_inspected() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("repo");
        fs::create_dir_all(&root).unwrap();
        assert!(
            Command::new("git")
                .args(["init", "-q"])
                .current_dir(&root)
                .status()
                .await
                .unwrap()
                .success()
        );
        fs::write(root.join("build.gradle"), "test").unwrap();
        let config =
            json!({"tests":{"targets":{"test":{"worker":"lab","reviewed":true,"kind":"local"}}}});
        save(&home.path().join("config.json"), &config).unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let reply = Arc::new(Mutex::new(Status::default()));
        let calls = count.clone();
        let accepted = reply.clone();
        let api = Router::new()
            .route(
                "/v1/info",
                get(|| async {
                    Json(json!({"protocol":"dt.worker/v1","host":false,"generationFence":true,"reportParts":true}))
                }),
            )
            .route("/v1/missing/{scope}", post(|| async { Json(json!([])) }))
            .route(
                "/v1/run",
                post(move |Json(b): Json<Build>| async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    let mut s = accepted.lock().unwrap();
                    s.manifest = digest(serde_json::to_vec(&b).unwrap());
                    s.scope = b.scope;
                    s.state = "finished".into();
                    StatusCode::BAD_GATEWAY
                }),
            )
            .route(
                "/v1/run/{run}",
                get(move || async move { Json(reply.lock().unwrap().clone()) }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        let c = fixture(home.path(), base, config);
        let run = nonce();
        let scope = nonce();
        let q = RequestPlan {
            lease: None,
            repository: None,
            database: None,
            lane: None,
            job: None,
            run: run.clone(),
            scope: scope.clone(),
            root,
            target: "test".into(),
            worker: "lab".into(),
            tool: Tool::Gradle,
            module: ".".into(),
            selectors: vec![],
            timeout_ms: 30000,
            bindings: Default::default(),
        };
        let result = start(State(c.clone()), Json(q)).await.ok().unwrap().0;
        assert_eq!(result["acknowledged"], false);
        assert_eq!(
            c.journal.record(&run, &scope, "lab", false).unwrap().state,
            "unknown"
        );
        assert!(
            c.journal
                .reserve(&nonce(), &scope, "test", "lab", None)
                .is_err()
        );
        c.reconcile().await.unwrap();
        c.reconcile().await.unwrap();
        assert_eq!(
            c.journal.record(&run, &scope, "lab", false).unwrap().state,
            "finished"
        );
        assert_eq!(count.load(Ordering::SeqCst), 1);
        server.abort();
        let _ = server.await;
        // The original server is gone. A second attempt can still be
        // cancelled, but only the returning worker may confirm the outcome.
        let second = nonce();
        let hash = nonce();
        c.journal
            .reserve(&second, &scope, "test", "lab", None)
            .unwrap();
        c.journal
            .prepare(&second, &hash, now() + 120, 1, 0)
            .unwrap();
        let reply = c.status(&second, &scope, true, None).await.unwrap();
        assert_eq!(reply.state, "cancelling");
        assert_eq!(
            c.journal.history(&scope, "lab").unwrap()["runs"][0]["cancelPending"],
            true
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut recovered = c.clone();
        recovered.base = format!("http://{}", listener.local_addr().unwrap());
        let approved = scope.clone();
        let api = Router::new().route(
            "/v1/run/{run}",
            axum::routing::delete(move |headers: axum::http::HeaderMap| async move {
                assert_eq!(headers["if-match"], format!("\"{hash}\""));
                Json(Status {
                    manifest: hash,
                    scope: approved,
                    state: "cancelled".into(),
                    ..Default::default()
                })
            }),
        );
        let replacement = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        recovered.reconcile().await.unwrap();
        assert_eq!(
            recovered
                .journal
                .record(&second, &scope, "lab", false)
                .unwrap()
                .state,
            "cancelled"
        );
        assert!(recovered.journal.pending("lab").unwrap().is_empty());
        replacement.abort();
    }
}
