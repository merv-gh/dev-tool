//! Two-level fair admission. A ticket owns either a bounded queue entry or
//! the entire reservation. Dropping it releases both without an async handoff.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

const MAX_REQUESTS: usize = 32;
const MAX_BYTES: usize = 64 << 20;
const MAX_SKIPS: usize = 8;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Lane {
    pub principal: String,
    pub story: String,
}
impl Lane {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            crate::id(&self.principal) && crate::id(&self.story),
            "invalid scheduling identity"
        );
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Resources {
    pub slots: usize,
    pub memory_mib: usize,
    pub cpu_millis: usize,
}
pub const BUILD: Resources = Resources {
    slots: 1,
    memory_mib: 3072,
    cpu_millis: 2000,
};
pub const POSTGRES: Resources = Resources {
    slots: 0,
    memory_mib: 512,
    cpu_millis: 500,
};
pub const RELAY: Resources = Resources {
    slots: 0,
    memory_mib: 48,
    cpu_millis: 125,
};
impl Resources {
    pub fn build(postgres: bool, relays: usize) -> Self {
        Self {
            slots: 1,
            memory_mib: BUILD.memory_mib
                + usize::from(postgres) * POSTGRES.memory_mib
                + relays * RELAY.memory_mib,
            cpu_millis: BUILD.cpu_millis
                + usize::from(postgres) * POSTGRES.cpu_millis
                + relays * RELAY.cpu_millis,
        }
    }
    pub fn routed(postgres: bool, routes: usize, network: bool) -> Self {
        // A database on a laptop network uses a second relay for loopback.
        Self::build(postgres, routes + usize::from(postgres && network))
    }
    pub fn fits(self, limit: Self) -> bool {
        self.slots <= limit.slots
            && self.memory_mib <= limit.memory_mib
            && self.cpu_millis <= limit.cpu_millis
    }
    fn remaining(self, used: Self) -> Self {
        Self {
            slots: self.slots.saturating_sub(used.slots),
            memory_mib: self.memory_mib.saturating_sub(used.memory_mib),
            cpu_millis: self.cpu_millis.saturating_sub(used.cpu_millis),
        }
    }
    pub fn slots(slots: usize) -> Self {
        let max = Self::build(true, 8);
        Self {
            slots,
            memory_mib: slots * max.memory_mib,
            cpu_millis: slots * max.cpu_millis,
        }
    }
    pub fn worker(slots: usize, host: bool) -> Result<Self> {
        // The non-Linux smoke worker can negotiate capabilities, but start()
        // refuses Docker jobs there. Never read procfs on macOS or Windows.
        if host || !cfg!(target_os = "linux") {
            return Ok(Self::slots(slots));
        }
        let cpus = std::thread::available_parallelism()?.get();
        let mem = std::fs::read_to_string("/proc/meminfo")?;
        let kib = mem
            .lines()
            .find_map(|s| s.strip_prefix("MemTotal:"))
            .and_then(|s| s.split_whitespace().next())
            .context("cannot read worker memory")?
            .parse::<usize>()?;
        let mib = kib / 1024;
        fn ceiling(key: &str, maximum: usize) -> Result<usize> {
            let value = match std::env::var_os(key) {
                Some(s) => s
                    .to_str()
                    .context("invalid resource limit")?
                    .parse()
                    .with_context(|| format!("invalid {key}"))?,
                None => maximum,
            };
            ensure!(value > 0, "invalid {key}");
            Ok(value.min(maximum))
        }
        Ok(Self {
            slots,
            memory_mib: ceiling(
                "DT_WORKER_MEMORY_MIB",
                mib.saturating_sub((mib / 10).clamp(256, 1024)),
            )?,
            cpu_millis: ceiling("DT_WORKER_CPU_MILLIS", cpus * 1000)?,
        })
    }
    pub fn docker_limits(self) -> [String; 2] {
        [
            format!("--memory={}m", self.memory_mib),
            format!(
                "--cpus={}.{:03}",
                self.cpu_millis / 1000,
                self.cpu_millis % 1000
            ),
        ]
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Admission {
    pub requested: Resources,
    pub queue_ms: Option<u64>,
}

#[derive(Clone)]
pub struct Scheduler(Arc<Mutex<State>>);
pub struct Ticket {
    id: u64,
    scheduler: Scheduler,
    ready: oneshot::Receiver<()>,
}
struct Entry {
    id: u64,
    lane: Lane,
    cost: Resources,
    bytes: usize,
    skips: usize,
    principal_turn: u64,
    story_turn: u64,
    waiting: Option<oneshot::Sender<()>>,
}
struct State {
    total: Resources,
    seq: u64,
    turn: u64,
    entries: Vec<Entry>,
}
#[derive(Serialize, Deserialize)]
pub struct Snapshot {
    pub total: Resources,
    pub free: Resources,
    pub queued: usize,
}
impl State {
    fn free(&self) -> Resources {
        self.entries
            .iter()
            .filter(|e| e.waiting.is_none())
            .fold(self.total, |r, e| r.remaining(e.cost))
    }
    fn schedule(&mut self) {
        loop {
            let free = self.free();
            if free.slots == 0 {
                break;
            }
            // Limit backfilling so smaller builds cannot postpone a large
            // request indefinitely. Keep the oldest aged request first.
            let aged = self
                .entries
                .iter()
                .find(|e| e.waiting.is_some() && e.skips >= MAX_SKIPS);
            let next = if let Some(e) = aged {
                e.cost.fits(free).then_some(e)
            } else {
                self.entries
                    .iter()
                    .filter(|e| e.waiting.is_some() && e.cost.fits(free))
                    .min_by_key(|e| (e.principal_turn, e.story_turn, e.id))
            };
            let Some(chosen) = next else { break };
            let id = chosen.id;
            let lane = chosen.lane.clone();
            self.turn += 1;
            for e in &mut self.entries {
                if e.lane.principal == lane.principal {
                    e.principal_turn = self.turn;
                    if e.lane.story == lane.story {
                        e.story_turn = self.turn;
                    }
                }
                if e.id == id {
                    let _ = e.waiting.take().unwrap().send(());
                } else if e.waiting.is_some() && e.id < id {
                    e.skips += 1;
                }
            }
        }
    }
}
impl Scheduler {
    pub fn new(total: Resources) -> Self {
        Self(Arc::new(Mutex::new(State {
            total,
            seq: 0,
            turn: 0,
            entries: vec![],
        })))
    }
    pub fn snapshot(&self) -> Snapshot {
        let s = self.0.lock().unwrap();
        Snapshot {
            total: s.total,
            free: s.free(),
            queued: s.entries.iter().filter(|e| e.waiting.is_some()).count(),
        }
    }
    pub fn submit(&self, lane: Lane, cost: Resources, bytes: usize) -> Result<Ticket> {
        let mut s = self.0.lock().unwrap();
        ensure!(cost.fits(s.total), "build exceeds worker resource limits");
        ensure!(
            s.entries.len() < MAX_REQUESTS
                && bytes <= MAX_BYTES.saturating_sub(s.entries.iter().map(|e| e.bytes).sum()),
            "build queue full"
        );
        Ok(self.insert(&mut s, lane, cost, bytes, false))
    }
    // A long-lived dependency must leave room for a consumer, even when
    // other dependencies are idle. Never jump ahead of a queued build.
    pub fn dependency(&self, cost: Resources) -> Result<Ticket> {
        let mut s = self.0.lock().unwrap();
        let after = s
            .entries
            .iter()
            .filter(|e| e.cost.slots == 0)
            .fold(s.total.remaining(cost), |r, e| r.remaining(e.cost));
        ensure!(
            cost.slots == 0
                && cost.fits(s.free())
                && BUILD.fits(after)
                && !s.entries.iter().any(|e| e.waiting.is_some())
                && s.entries.len() < MAX_REQUESTS,
            "insufficient free capacity for a dependency and its consumer"
        );
        Ok(self.insert(&mut s, Lane::default(), cost, 0, true))
    }
    // Recovery may start above today's limits. Never forget a live resource
    // because an operator has lowered the ceiling since the previous boot.
    pub fn recover(&self, cost: Resources) -> Ticket {
        let mut s = self.0.lock().unwrap();
        self.insert(&mut s, Lane::default(), cost, 0, true)
    }
    fn insert(
        &self,
        s: &mut State,
        lane: Lane,
        cost: Resources,
        bytes: usize,
        active: bool,
    ) -> Ticket {
        let principal_turn = s
            .entries
            .iter()
            .find(|e| e.lane.principal == lane.principal)
            .map_or(0, |e| e.principal_turn);
        let story_turn = s
            .entries
            .iter()
            .find(|e| e.lane == lane)
            .map_or(0, |e| e.story_turn);
        let (send, ready) = oneshot::channel();
        s.seq += 1;
        let id = s.seq;
        s.entries.push(Entry {
            id,
            lane,
            cost,
            bytes,
            skips: 0,
            principal_turn,
            story_turn,
            waiting: (!active).then_some(send),
        });
        s.schedule();
        Ticket {
            id,
            scheduler: self.clone(),
            ready,
        }
    }
}
impl Ticket {
    pub async fn wait(&mut self) -> Result<()> {
        Ok((&mut self.ready).await?)
    }
}
impl Drop for Ticket {
    fn drop(&mut self) {
        let mut s = self.scheduler.0.lock().unwrap();
        s.entries.retain(|e| e.id != self.id);
        s.schedule();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lane(p: &str, story: &str) -> Lane {
        Lane {
            principal: crate::digest(p),
            story: crate::digest(story),
        }
    }
    fn ready(t: &mut Ticket) -> bool {
        t.ready.try_recv().is_ok()
    }
    #[test]
    fn fair_across_principals_then_stories() {
        let pool = Scheduler::new(Resources::slots(1));
        let take = |p, s| pool.submit(lane(p, s), BUILD, 1).unwrap();
        let first = take("a", "chat");
        let mut same = take("a", "chat");
        let mut other_chat = take("a", "another");
        let mut other_user = take("b", "chat");
        let mut b2 = take("b", "chat");
        assert_eq!(pool.snapshot().queued, 4);
        drop(first);
        assert!(ready(&mut other_user));
        drop(other_user);
        assert!(ready(&mut other_chat));
        drop(other_chat);
        assert!(ready(&mut b2));
        drop(b2);
        assert!(ready(&mut same));
    }
    #[test]
    fn reserves_all_or_none_and_stops_backfilling_when_aged() {
        let pool = Scheduler::new(Resources {
            slots: 2,
            cpu_millis: 4500,
            memory_mib: 6200,
        });
        let first = pool.submit(lane("a", "1"), BUILD, 1).unwrap();
        let mut big = pool
            .submit(lane("b", "2"), Resources::build(true, 0), 1)
            .unwrap();
        for _ in 0..MAX_SKIPS {
            let mut small = pool.submit(lane("c", "3"), BUILD, 1).unwrap();
            assert!(ready(&mut small));
            assert_eq!(pool.snapshot().free.memory_mib, 56);
            assert!(!ready(&mut big));
        }
        let mut last = pool.submit(lane("c", "3"), BUILD, 1).unwrap();
        assert!(!ready(&mut last));
        drop(first);
        assert!(ready(&mut big));
        assert!(!ready(&mut last));
        drop(big);
        assert!(ready(&mut last));
    }
    #[test]
    fn queue_cancellation_and_restart_cleanup_restore_capacity() {
        let pool = Scheduler::new(Resources {
            slots: 2,
            cpu_millis: 4000,
            memory_mib: 7000,
        });
        let pending = pool.recover(Resources::build(true, 8));
        let cancelled = pool.submit(lane("a", "1"), BUILD, 1).unwrap();
        let mut next = pool.submit(lane("b", "2"), BUILD, 1).unwrap();
        assert_eq!(pool.snapshot().queued, 2);
        assert_eq!(pool.snapshot().free.cpu_millis, 500);
        drop(cancelled);
        assert_eq!(pool.snapshot().queued, 1);
        drop(pending);
        assert!(ready(&mut next));
        drop(next);
        assert_eq!(pool.snapshot().free, pool.snapshot().total);
    }
    #[test]
    fn limits_include_each_relay_and_queue_metadata() {
        let pool = Scheduler::new(Resources {
            slots: 2,
            cpu_millis: 2625,
            memory_mib: 3632,
        });
        let lane = lane("a", "1");
        assert!(
            pool.submit(lane.clone(), Resources::build(true, 2), 1)
                .is_err()
        );
        let job = pool
            .submit(lane.clone(), Resources::build(true, 1), MAX_BYTES)
            .unwrap();
        assert!(pool.submit(lane.clone(), BUILD, 1).is_err());
        assert_eq!(pool.snapshot().free.cpu_millis, 0);
        drop(job);
        let jobs: Vec<_> = (0..MAX_REQUESTS)
            .map(|_| pool.submit(lane.clone(), BUILD, 1).unwrap())
            .collect();
        assert!(pool.submit(lane.clone(), BUILD, 1).is_err());
        drop(jobs);
        assert!(pool.submit(lane, BUILD, 1).is_ok());
        assert_eq!(RELAY.docker_limits(), ["--memory=48m", "--cpus=0.125"]);
    }
}
