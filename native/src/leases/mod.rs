//! Durable dependency leases. SQLite is authoritative. The worker home lock
//! serializes recovery and each active lease owns a resource reservation.
mod docker;
use crate::{
    admission::{POSTGRES, Resources, Scheduler, Ticket},
    digest, id, nonce, now,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Template {
    Postgres,
    RedisCache,
}
impl Template {
    fn cost(self) -> Resources {
        match self {
            Self::Postgres => POSTGRES,
            Self::RedisCache => Resources {
                slots: 0,
                memory_mib: 192,
                cpu_millis: 250,
            },
        }
    }
    fn binding(self) -> &'static str {
        match self {
            Self::Postgres => "postgres",
            Self::RedisCache => "redis",
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Definition {
    version: u8,
    name: String,
    template: Template,
    worker: String,
    ttl_ms: u64,
}
fn ttl(ms: u64) -> Result<u64> {
    ensure!(
        (60000..=86400000).contains(&ms),
        "ttl_ms must be 60000..86400000"
    );
    Ok(ms.div_ceil(1000))
}
impl Definition {
    fn validate(&self) -> Result<()> {
        ttl(self.ttl_ms)?;
        ensure!(
            self.version == 2
                && self.worker == "lab"
                && (1..=48).contains(&self.name.len())
                && self
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
            "invalid v2 definition"
        );
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    id: String,
    definition: Definition,
    revision: String,
    image_id: String,
}
impl Saved {
    fn new(definition: Definition, image_id: String) -> Result<Self> {
        definition.validate()?;
        ensure!(
            image_id.strip_prefix("sha256:").is_some_and(id),
            "invalid image id"
        );
        let revision = digest(serde_json::to_vec(&(&definition, &image_id))?);
        Ok(Self {
            id: format!("native-def-{}", definition.name),
            definition,
            image_id,
            revision,
        })
    }
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Catalog,
    Plan {
        definition: Definition,
    },
    Save {
        definition: Definition,
        expected_revision: Option<String>,
    },
    Definition {
        id: String,
    },
    List,
    Start {
        definition: String,
        idempotency_key: String,
    },
    Status {
        id: String,
    },
    Logs {
        id: String,
        lines: usize,
    },
    Bindings {
        id: String,
    },
    Control {
        id: String,
        action: String,
        expected_generation: u64,
        ttl_ms: Option<u64>,
    },
    Observe {
        id: String,
        expected_generation: u64,
        object: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub owner: String,
    action: Action,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reference {
    pub id: String,
    pub generation: u64,
    pub binding: String,
}
impl Reference {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.id.strip_prefix("native-run-").is_some_and(id)
                && self.generation > 0
                && matches!(self.binding.as_str(), "postgres" | "redis"),
            "invalid service_lease binding"
        );
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Starting,
    Checking,
    Ready,
    Stopping,
    CleanupPending,
    Stopped,
    Failed,
    Expired,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
enum End {
    Stop,
    Expire,
    Fail,
    Reset,
}
#[derive(Clone, Serialize, Deserialize)]
struct Lease {
    id: String,
    owner: String,
    saved: Saved,
    claim: String,
    generation: u64,
    created: u64,
    initial_expiry: u64,
    expires: u64,
    state: Phase,
    end: End,
    network: Option<String>,
    container: Option<String>,
    started_at: String,
    events: Vec<Value>,
    evidence: Vec<Value>,
}
impl Lease {
    fn new(owner: &str, saved: Saved) -> Result<Self> {
        let created = now();
        let expires = created + ttl(saved.definition.ttl_ms)?;
        let mut r = Self {
            id: format!("native-run-{}", nonce()),
            owner: owner.into(),
            saved,
            claim: nonce(),
            generation: 1,
            created,
            initial_expiry: expires,
            expires,
            state: Phase::Starting,
            end: End::Stop,
            network: None,
            container: None,
            started_at: String::new(),
            events: vec![],
            evidence: vec![],
        };
        r.change(Phase::Starting, "accepted");
        Ok(r)
    }
    fn change(&mut self, state: Phase, note: &str) {
        self.state = state;
        self.events.push(
            json!({"at":now(),"generation":self.generation,"state":self.state,"message":note}),
        );
        if self.events.len() > 64 {
            self.events.remove(0);
        }
    }
    fn terminal(&self) -> bool {
        matches!(self.state, Phase::Stopped | Phase::Expired | Phase::Failed)
    }
    fn ready(&self, generation: u64) -> Result<()> {
        ensure!(self.generation == generation, "stale generation");
        ensure!(
            self.state == Phase::Ready && self.expires > now(),
            "lease unavailable or expired"
        );
        Ok(())
    }
    fn reference(&self) -> Reference {
        Reference {
            id: self.id.clone(),
            generation: self.generation,
            binding: self.saved.definition.template.binding().into(),
        }
    }
    fn view(&self, busy: bool) -> Value {
        json!({"version":2,"id":self.id,"name":self.saved.definition.name,"worker":self.saved.definition.worker,
            "definition":self.saved.id,"definitionRevision":self.saved.revision,"template":self.saved.definition.template,
            "imageId":self.saved.image_id,"state":self.state,"generation":self.generation,"created":self.created,
            "expires":self.expires,"busy":busy,"cleanupPending":matches!(self.state,Phase::CleanupPending|Phase::Stopping),
            "events":self.events,"evidence":self.evidence})
    }
}
struct Active {
    next_check: u64,
    _ticket: Ticket,
    consumer: Option<CancellationToken>,
}
struct Store {
    db: Connection,
    active: HashMap<String, Active>,
}
impl Store {
    fn load(&self, owner: &str, id: &str) -> Result<Lease> {
        let data: String = self
            .db
            .query_row(
                "SELECT body FROM leases WHERE owner=? AND id=?",
                params![owner, id],
                |row| row.get(0),
            )
            .optional()?
            .context("unknown environment")?;
        Ok(serde_json::from_str(&data)?)
    }
    fn save(&mut self, r: &Lease) -> Result<()> {
        ensure!(
            self.db.execute(
                "UPDATE leases SET body=?,active=? WHERE owner=? AND id=?",
                params![serde_json::to_string(r)?, !r.terminal(), r.owner, r.id]
            )? == 1,
            "missing lease"
        );
        if r.terminal() {
            self.active.remove(&r.id);
        }
        Ok(())
    }
    fn busy(&self, id: &str) -> bool {
        self.active.get(id).is_some_and(|v| v.consumer.is_some())
    }
    fn definition(&self, owner: &str, id: &str) -> Result<Option<Saved>> {
        let body: Option<String> = self
            .db
            .query_row(
                "SELECT body FROM definitions WHERE owner=? AND id=?",
                params![owner, id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(body.map(|s| serde_json::from_str(&s)).transpose()?)
    }
    fn save_definition(&self, owner: &str, s: &Saved, expected: Option<String>) -> Result<Value> {
        let current = self.definition(owner, &s.id)?;
        ensure!(
            current.as_ref().map(|d| &d.revision) == expected.as_ref(),
            "definition revision conflict"
        );
        if current.is_none() {
            let count: u64 = self.db.query_row(
                "SELECT count(*) FROM definitions WHERE owner=?",
                [owner],
                |r| r.get(0),
            )?;
            ensure!(count < 64, "definition limit reached");
        }
        self.db.execute("INSERT INTO definitions(owner,id,body) VALUES(?,?,?) ON CONFLICT(owner,id) DO UPDATE SET body=excluded.body",params![owner,s.id,serde_json::to_string(s)?])?;
        Ok(json!(s))
    }
    fn list(&self, owner: &str) -> Result<Value> {
        let mut defs = self
            .db
            .prepare("SELECT body FROM definitions WHERE owner=? ORDER BY id")?;
        let mut definitions = vec![];
        for data in defs.query_map([owner], |r| r.get::<_, String>(0))? {
            definitions.push(serde_json::from_str::<Saved>(&data?)?);
        }
        let mut rows = self.db.prepare(
            "SELECT body FROM leases WHERE owner=? ORDER BY active DESC,rowid DESC LIMIT 50",
        )?;
        let mut runs = vec![];
        for data in rows.query_map([owner], |r| r.get::<_, String>(0))? {
            let r: Lease = serde_json::from_str(&data?)?;
            let mut view = r.view(self.busy(&r.id));
            view.as_object_mut().unwrap().remove("events");
            view.as_object_mut().unwrap().remove("evidence");
            runs.push(view);
        }
        Ok(json!({"version":2,"definitions":definitions,"runs":runs}))
    }
    fn control(
        &mut self,
        owner: &str,
        id: &str,
        generation: u64,
        action: &str,
        ms: Option<u64>,
    ) -> Result<Value> {
        let mut r = self.load(owner, id)?;
        ensure!(r.generation == generation, "stale generation");
        if action == "renew" {
            r.ready(generation)?;
            r.expires = now() + ttl(ms.unwrap_or(r.saved.definition.ttl_ms))?;
            r.change(Phase::Ready, "renewed");
        } else if matches!(action, "reset" | "restart" | "stop") {
            if action != "stop" {
                r.ready(generation)?;
                ensure!(!self.busy(id), "lease in use");
                r.end = End::Reset;
            } else if r.terminal() {
                return Ok(r.view(false));
            } else {
                r.end = End::Stop;
            }
            r.change(Phase::Stopping, action);
        } else {
            bail!("unsupported v2 control")
        }
        self.save(&r)?;
        if action == "stop"
            && let Some(stop) = self.active.get(id).and_then(|v| v.consumer.as_ref())
        {
            stop.cancel();
        }
        Ok(r.view(self.busy(id)))
    }
}

pub(crate) struct Manager {
    store: Mutex<Store>,
    capacity: Scheduler,
}
pub(crate) struct Pin {
    manager: Arc<Manager>,
    lease: Lease,
}
impl Drop for Pin {
    fn drop(&mut self) {
        if let Some(active) = self
            .manager
            .store
            .lock()
            .unwrap()
            .active
            .get_mut(&self.lease.id)
        {
            active.consumer = None;
        }
    }
}
impl Pin {
    pub async fn network(&self) -> Result<String> {
        self.lease
            .verify()
            .await
            .map_err(|_| anyhow::anyhow!("lease health or ownership check failed"))?;
        self.lease.network.clone().context("missing lease network")
    }
}
impl Manager {
    pub fn open(home: &Path, capacity: Scheduler) -> Result<Arc<Self>> {
        let db = Connection::open(home.join("leases.sqlite"))?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS definitions(owner TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner,id)) STRICT;
            CREATE TABLE IF NOT EXISTS leases(owner TEXT NOT NULL,id TEXT PRIMARY KEY,request_key TEXT NOT NULL,active INTEGER NOT NULL,body TEXT NOT NULL,UNIQUE(owner,request_key)) STRICT;
            CREATE INDEX IF NOT EXISTS active_leases ON leases(active);")?;
        let mut store = Store {
            db,
            active: HashMap::new(),
        };
        let rows = store
            .db
            .prepare("SELECT body FROM leases WHERE active=1")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut jobs = vec![];
        for raw in rows {
            let mut r: Lease = serde_json::from_str(&raw)?;
            r.saved.definition.validate()?;
            ensure!(
                id(&r.claim) && id(&r.owner) && r.id.strip_prefix("native-run-").is_some_and(id),
                "invalid lease record"
            );
            match r.state {
                Phase::Starting => {
                    r.end = End::Fail;
                    r.change(Phase::Stopping, "worker restarted during allocation");
                }
                Phase::Ready => r.change(Phase::Checking, "checking after worker restart"),
                _ => {}
            }
            store.save(&r)?;
            store.active.insert(
                r.id.clone(),
                Active {
                    _ticket: capacity.recover(r.saved.definition.template.cost()),
                    consumer: None,
                    next_check: now() + 30,
                },
            );
            jobs.push((r.owner, r.id));
        }
        let manager = Arc::new(Self {
            store: Mutex::new(store),
            capacity,
        });
        for (owner, id) in jobs {
            manager.watch(owner, id);
        }
        Ok(manager)
    }
    pub fn pin(
        self: &Arc<Self>,
        owner: &str,
        binding: &Reference,
        stop: CancellationToken,
    ) -> Result<Pin> {
        let mut s = self.store.lock().unwrap();
        let r = s.load(owner, &binding.id)?;
        r.ready(binding.generation)?;
        ensure!(r.reference().binding == binding.binding, "wrong binding");
        let active = s.active.get_mut(&r.id).context("inactive lease")?;
        ensure!(active.consumer.is_none(), "lease in use");
        active.consumer = Some(stop);
        Ok(Pin {
            manager: self.clone(),
            lease: r,
        })
    }
    fn start(self: &Arc<Self>, owner: &str, definition: &str, key: &str) -> Result<Value> {
        ensure!(
            !key.trim().is_empty() && key.len() <= 256,
            "invalid idempotency_key"
        );
        let mut s = self.store.lock().unwrap();
        let saved = s
            .definition(owner, definition)?
            .context("unknown definition")?;
        let hash = digest(key);
        let existing: Option<String> =
            s.db.query_row(
                "SELECT body FROM leases WHERE owner=? AND request_key=?",
                params![owner, hash],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(row) = existing {
            let r: Lease = serde_json::from_str(&row)?;
            ensure!(
                r.saved.revision == saved.revision,
                "idempotency key already used for a different definition revision"
            );
            return Ok(r.view(s.busy(&r.id)));
        }
        let count: u64 = s.db.query_row(
            "SELECT count(*) FROM leases WHERE owner=? AND active=1",
            [owner],
            |r| r.get(0),
        )?;
        ensure!(
            count < 2 && s.active.len() < 8,
            "active lease limit reached"
        );
        let ticket = self.capacity.dependency(saved.definition.template.cost())?;
        let r = Lease::new(owner, saved)?;
        s.db.execute(
            "INSERT INTO leases(owner,id,request_key,active,body) VALUES(?,?,?,1,?)",
            params![owner, r.id, hash, serde_json::to_string(&r)?],
        )?;
        s.active.insert(
            r.id.clone(),
            Active {
                _ticket: ticket,
                consumer: None,
                next_check: now() + 30,
            },
        );
        self.watch(owner.to_owned(), r.id.clone());
        Ok(r.view(false))
    }
    fn watch(self: &Arc<Self>, owner: String, id: String) {
        let manager = self.clone();
        tokio::spawn(async move {
            loop {
                let delay = match manager.step(&owner, &id).await {
                    Ok(None) => return,
                    Ok(Some(s)) => s,
                    Err(e) => {
                        eprintln!("lease journal retry {id}: {e}");
                        5
                    }
                };
                tokio::time::sleep(Duration::from_secs(delay)).await;
            }
        });
    }
    // A single supervisor owns Docker changes per run. Re-read state after
    // every await so an earlier operation cannot undo stop or expiry.
    async fn step(&self, owner: &str, id: &str) -> Result<Option<u64>> {
        let r = {
            let mut s = self.store.lock().unwrap();
            let mut r = s.load(owner, id)?;
            if r.terminal() {
                return Ok(None);
            }
            if r.expires <= now() && !matches!(r.state, Phase::Stopping | Phase::CleanupPending) {
                r.end = End::Expire;
                r.change(Phase::Stopping, "TTL expired");
                s.save(&r)?;
            }
            if matches!(r.state, Phase::Stopping | Phase::CleanupPending)
                && let Some(stop) = s.active.get(id).and_then(|a| a.consumer.as_ref())
            {
                stop.cancel();
                return Ok(Some(1));
            }
            r
        };
        match r.state {
            Phase::Starting | Phase::Checking => {
                let started = if r.state == Phase::Starting {
                    r.provision().await.map(Some)
                } else {
                    r.verify().await.map(|_| None)
                };
                let mut s = self.store.lock().unwrap();
                let mut current = s.load(owner, id)?;
                if current.state == r.state {
                    match started {
                        Ok(ids) => {
                            if let Some((net, c, time)) = ids {
                                current.network = Some(net);
                                current.container = Some(c);
                                current.started_at = time;
                            }
                            current.change(Phase::Ready, "protocol ready");
                        }
                        Err(_) => {
                            current.end = End::Fail;
                            current.change(Phase::Stopping,"dependency failed to start or verify, check Docker and pinned image");
                        }
                    }
                    s.save(&current)?;
                }
                Ok(Some(0))
            }
            Phase::Ready => {
                let check = {
                    let mut s = self.store.lock().unwrap();
                    let a = s.active.get_mut(id).context("inactive lease")?;
                    if a.consumer.is_none() && now() >= a.next_check {
                        a.next_check = now() + 30;
                        true
                    } else {
                        false
                    }
                };
                if check
                    && tokio::time::timeout(Duration::from_secs(8), r.verify())
                        .await
                        .is_ok_and(|v| v.is_err())
                {
                    let mut s = self.store.lock().unwrap();
                    let mut current = s.load(owner, id)?;
                    if current.state == Phase::Ready && !s.busy(id) {
                        current.change(Phase::Checking, "rechecking dependency health");
                        s.save(&current)?;
                    }
                }
                Ok(Some(1))
            }
            Phase::Stopping | Phase::CleanupPending => {
                let cleaned = r.remove().await.is_ok();
                let mut s = self.store.lock().unwrap();
                let mut current = s.load(owner, id)?;
                if !cleaned {
                    if current.state != Phase::CleanupPending {
                        current.change(
                            Phase::CleanupPending,
                            "cleanup blocked by Docker, identity mismatch or attached consumer",
                        );
                        s.save(&current)?;
                    }
                    return Ok(Some(5));
                }
                match current.end {
                    End::Fail => current.change(Phase::Failed, "failed allocation cleaned"),
                    End::Expire => current.change(Phase::Expired, "expired and cleaned"),
                    End::Stop => current.change(Phase::Stopped, "stopped and cleaned"),
                    End::Reset => {
                        current.generation += 1;
                        current.claim = nonce();
                        current.end = End::Stop;
                        current.network = None;
                        current.container = None;
                        current.started_at.clear();
                        current.expires = now() + ttl(current.saved.definition.ttl_ms)?;
                        current.initial_expiry = current.expires;
                        current.change(Phase::Starting, "previous generation removed");
                    }
                }
                s.save(&current)?;
                Ok((!current.terminal()).then_some(0))
            }
            _ => Ok(None),
        }
    }

    pub async fn handle(self: &Arc<Self>, q: Request) -> Result<Value> {
        ensure!(id(&q.owner), "invalid owner");
        let owner = &q.owner;
        match q.action {
            Action::Catalog => {
                let (pg, redis) = tokio::join!(
                    Template::Postgres.describe(),
                    Template::RedisCache.describe()
                );
                Ok(
                    json!({"version":2,"worker":"lab","templates":[pg,redis],"ttl_ms":[60000,86400000],
                    "limits":{"perOwner":2,"worker":8},"capacity":self.capacity.snapshot()}),
                )
            }
            Action::Plan { definition } => {
                definition.validate()?;
                Ok(
                    json!({"version":2,"definition":definition,"plan":definition.template.describe().await,"capacity":self.capacity.snapshot()}),
                )
            }
            Action::Save {
                definition,
                expected_revision,
            } => {
                definition.validate()?;
                let sha = definition
                    .template
                    .resolve()
                    .await
                    .map_err(|_| anyhow::anyhow!("template image unavailable on worker"))?;
                let saved = Saved::new(definition, sha)?;
                self.store
                    .lock()
                    .unwrap()
                    .save_definition(owner, &saved, expected_revision)
            }
            Action::Definition { id } => Ok(json!(
                self.store
                    .lock()
                    .unwrap()
                    .definition(owner, &id)?
                    .context("unknown definition")?
            )),
            Action::List => self.store.lock().unwrap().list(owner),
            Action::Start {
                definition,
                idempotency_key,
            } => self.start(owner, &definition, &idempotency_key),
            Action::Control {
                id,
                action,
                expected_generation,
                ttl_ms,
            } => {
                self.store
                    .lock()
                    .unwrap()
                    .control(owner, &id, expected_generation, &action, ttl_ms)
            }
            Action::Status { id } => {
                let s = self.store.lock().unwrap();
                Ok(s.load(owner, &id)?.view(s.busy(&id)))
            }
            Action::Logs { id, lines } => {
                ensure!((1..=500).contains(&lines), "invalid log limit");
                let r = self.store.lock().unwrap().load(owner, &id)?;
                Ok(json!({"id":id,"events":&r.events[r.events.len().saturating_sub(lines)..]}))
            }
            Action::Bindings { id } => {
                let r = self.store.lock().unwrap().load(owner, &id)?;
                r.ready(r.generation)?;
                let endpoint = match r.saved.definition.template {
                    Template::Postgres => "postgres:5432",
                    Template::RedisCache => "redis:6379",
                };
                Ok(
                    json!({"target":"lab-offline","service_lease":r.reference(),"privateEndpoint":endpoint,"expires":r.expires}),
                )
            }
            Action::Observe {
                id,
                expected_generation,
                object,
            } => {
                let reference = self.store.lock().unwrap().load(owner, &id)?.reference();
                ensure!(
                    reference.generation == expected_generation,
                    "stale generation"
                );
                let pin = self.pin(owner, &reference, CancellationToken::new())?;
                pin.network().await?;
                let evidence = pin.lease.observe(&object).await.map_err(|_| {
                    anyhow::anyhow!("observation failed, check object name and availability")
                })?;
                let mut s = self.store.lock().unwrap();
                let mut r = s.load(owner, &id)?;
                r.ready(expected_generation)?;
                r.evidence.push(evidence.clone());
                if r.evidence.len() > 32 {
                    r.evidence.remove(0);
                }
                s.save(&r)?;
                Ok(json!({"id":id,"evidence":evidence}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::admission::BUILD;
    fn definition() -> Definition {
        Definition {
            version: 2,
            name: "one".into(),
            template: Template::Postgres,
            worker: "lab".into(),
            ttl_ms: 60000,
        }
    }
    fn saved() -> Saved {
        Saved::new(definition(), format!("sha256:{}", nonce())).unwrap()
    }
    #[test]
    fn only_reviewed_shapes_and_durations() {
        let mut d = definition();
        for ms in [0, 59999, 86400001, u64::MAX] {
            d.ttl_ms = ms;
            assert!(d.validate().is_err());
        }
        let mut d = definition();
        d.worker = "other".into();
        assert!(d.validate().is_err());
        for key in ["image", "args", "mount", "owner", "network", "privileged"] {
            let mut data = json!(definition());
            data[key] = json!("x");
            assert!(serde_json::from_value::<Definition>(data).is_err())
        }
        assert!(
            serde_json::from_value::<Reference>(
                json!({"id":"x","generation":1,"binding":"redis","network":"host"})
            )
            .is_err()
        );
    }
    #[test]
    fn dependencies_preserve_room_for_a_build() {
        let s = Scheduler::new(Resources::build(true, 0));
        let hold = s.dependency(POSTGRES).unwrap();
        assert!(s.dependency(POSTGRES).is_err());
        assert_eq!(s.snapshot().free, BUILD);
        drop(hold);
        assert!(s.dependency(POSTGRES).is_ok());
    }
    // A current-thread runtime never polls the spawned Docker supervisor
    // during these synchronous journal and ownership checks.
    #[tokio::test]
    async fn fenced_writes_and_single_consumer() {
        let home = tempfile::tempdir().unwrap();
        let m = Manager::open(home.path(), Scheduler::new(Resources::slots(2))).unwrap();
        let owner = nonce();
        let saved = saved();
        let s = m.store.lock().unwrap();
        s.save_definition(&owner, &saved, None).unwrap();
        assert!(s.save_definition(&owner, &saved, None).is_err());
        drop(s);
        let run = m.start(&owner, &saved.id, "retry").unwrap();
        let id = run["id"].as_str().unwrap();
        assert_eq!(m.start(&owner, &saved.id, "retry").unwrap(), run);
        assert!(m.start(&nonce(), &saved.id, "retry").is_err());
        let mut s = m.store.lock().unwrap();
        let mut r = s.load(&owner, id).unwrap();
        r.change(Phase::Ready, "fixture");
        s.save(&r).unwrap();
        assert!(s.control(&owner, id, 2, "stop", None).is_err());
        assert_eq!(s.list(&nonce()).unwrap()["runs"], json!([]));
        assert!(!s.list(&owner).unwrap().to_string().contains(&r.claim));
        drop(s);
        let mut reference = r.reference();
        let stop = CancellationToken::new();
        assert!(m.pin(&nonce(), &reference, stop.clone()).is_err());
        reference.binding = "redis".into();
        assert!(m.pin(&owner, &reference, stop.clone()).is_err());
        let guard = m.pin(&owner, &r.reference(), stop.clone()).unwrap();
        assert!(m.pin(&owner, &r.reference(), stop.clone()).is_err());
        let mut s = m.store.lock().unwrap();
        assert!(s.control(&owner, id, 1, "reset", None).is_err());
        s.control(&owner, id, 1, "stop", None).unwrap();
        assert!(stop.is_cancelled() && s.busy(id));
        drop(s);
        drop(guard);
        assert!(!m.store.lock().unwrap().busy(id));
        assert!(m.pin(&owner, &r.reference(), stop).is_err());
    }
}
