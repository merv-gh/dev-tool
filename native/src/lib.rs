//! Shared, versioned protocol. A request can select a test profile, never a command.
pub mod admission;
pub mod artifacts;
pub mod broker;
mod catalog;
pub mod coordinator;
pub mod database;
mod dispatch;
pub mod evidence;
#[cfg(target_os = "linux")]
pub mod gateway;
mod jobs;
mod journal;
pub mod leases;
pub mod pairing;
pub mod personal;
mod reports;
pub mod repository;
mod runtime;
mod semantic;
mod testcontainers;
pub mod worker;

use anyhow::{Result, ensure};
use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;

pub const MAX_FILE: usize = 16 << 20;
pub const MAX_TREE: usize = 256 << 20;
pub fn digest(b: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(b))
}
pub fn nonce() -> String {
    digest(rand::random::<[u8; 32]>())
}
pub fn id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn auth(h: &HeaderMap, secret: &str) -> bool {
    h.get("authorization")
        .is_some_and(|v| bool::from(v.as_bytes().ct_eq(format!("Bearer {secret}").as_bytes())))
}
pub fn token() -> Result<String> {
    let s = std::env::var("DT_WORKER_TOKEN")?;
    ensure!(
        s.len() >= 32 && s.bytes().all(|c| c.is_ascii_graphic()),
        "DT_WORKER_TOKEN needs at least 32 non-space ASCII characters"
    );
    Ok(s)
}
pub fn save(path: &Path, v: &impl Serialize) -> Result<()> {
    use std::io::Write;
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    file.write_all(&serde_json::to_vec(v)?)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}
#[derive(Debug)]
pub struct MissingRun;
impl std::fmt::Display for MissingRun {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("unknown worker run")
    }
}
impl std::error::Error for MissingRun {}
pub struct Error(pub anyhow::Error);
impl From<anyhow::Error> for Error {
    fn from(v: anyhow::Error) -> Self {
        Self(v)
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let code = if self.0.is::<MissingRun>() {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::BAD_REQUEST
        };
        (code, self.0.to_string()).into_response()
    }
}
pub type Api<T> = Result<axum::Json<T>, Error>;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct File {
    pub path: String,
    pub sha: String,
    pub size: usize,
    pub executable: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Gradle,
    Maven,
    Node,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Requirements {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub network: bool,
    pub tool: Tool,
    pub postgres: bool,
    pub relay: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub network: bool,
    pub host: String,
    pub port: u16,
    pub capability: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Build {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<leases::Reference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<repository::Repository>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<database::Choice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database_context: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lane: Option<admission::Lane>,
    pub generation: u64,
    pub run: String,
    pub scope: String,
    pub files: Vec<File>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    pub tool: Tool,
    pub module: String,
    pub selectors: Vec<String>,
    pub expires: u64,
    pub routes: Vec<Grant>,
    pub postgres: bool,
    pub use_image_tool: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gradle_build_cache: bool,
    pub resolve_dependencies: bool,
    pub bindings: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Transition {
    pub seq: u64,
    pub state: String,
    pub at: u64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Status {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<leases::Reference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub postgres: Option<database::Receipt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub admission: Option<admission::Admission>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<Transition>,
    #[serde(default)]
    pub scope: String,
    pub state: String,
    pub message: String,
    pub output: String,
    pub code: Option<i32>,
    pub reports: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<evidence::Artifact>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cached: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gradle_compile_hits: Option<usize>,
    pub root: String,
    pub elapsed_ms: u64,
    pub manifest: String,
    pub cleanup_pending: bool,
}
impl Status {
    pub fn terminal(&self) -> bool {
        !matches!(self.state.as_str(), "queued" | "running")
    }
}
