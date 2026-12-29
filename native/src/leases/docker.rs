//! Docker operations for the reviewed dependency catalog. No caller-supplied
//! image, argument, path, host port, network name or shell expression.
use super::{Lease, Template};
use crate::{
    id,
    runtime::{docker, image},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::time::Duration;

impl Template {
    pub(super) async fn resolve(self) -> Result<String> {
        let tag = match self {
            Self::Postgres => image("DT_PG_IMAGE", "postgres:16-alpine"),
            Self::RedisCache => image("DT_REDIS_IMAGE", "redis:7-alpine"),
        };
        let sha = docker(&["image", "inspect", "--format", "{{.Id}}", &tag]).await?;
        ensure!(
            sha.strip_prefix("sha256:").is_some_and(id),
            "invalid image identity"
        );
        Ok(sha)
    }
    pub(super) async fn describe(self) -> Value {
        let sha = self.resolve().await.ok();
        let (endpoint, health, env) = match self {
            Self::Postgres => (
                "postgres:5432",
                "SELECT 1",
                vec![
                    "DATABASE_URL",
                    "SPRING_DATASOURCE_URL",
                    "SPRING_DATASOURCE_USERNAME",
                    "SPRING_DATASOURCE_PASSWORD",
                ],
            ),
            Self::RedisCache => (
                "redis:6379",
                "PING",
                vec![
                    "REDIS_URL",
                    "SPRING_DATA_REDIS_HOST",
                    "SPRING_DATA_REDIS_PORT",
                ],
            ),
        };
        json!({"template":self,"imageId":sha,"available":sha.is_some(),"resources":self.cost(),
            "binding":self.binding(),"privateEndpoint":endpoint,"health":health,"variables":env,
            "consumers":["test_run"],"target":"lab-offline","storage":"tmpfs","cleanup":"stop or expiry"})
    }
}

impl Lease {
    fn labels(&self) -> [String; 5] {
        [
            format!("dt.lease={}", self.id),
            format!("dt.generation={}", self.generation),
            format!("dt.owner={}", self.owner),
            format!("dt.expires={}", self.initial_expiry),
            format!("dt.claim={}", self.claim),
        ]
    }
    // Find resources even if the worker crashed between create and recording
    // the Docker IDs. Never delete or attach on a partial label match.
    async fn lookup(&self, network: bool) -> Result<Option<String>> {
        let filter = format!("label=dt.lease={}", self.id);
        let ids = if network {
            docker(&["network", "ls", "--no-trunc", "-q", "--filter", &filter]).await?
        } else {
            docker(&["ps", "-aq", "--no-trunc", "--filter", &filter]).await?
        };
        if ids.is_empty() {
            return Ok(None);
        }
        ensure!(id(&ids), "ambiguous dependency identity");
        let (recorded, raw) = if network {
            (
                &self.network,
                docker(&["network", "inspect", "--format", "{{json .Labels}}", &ids]).await?,
            )
        } else {
            (
                &self.container,
                docker(&[
                    "inspect",
                    "--type",
                    "container",
                    "--format",
                    "{{json .Config.Labels}}",
                    &ids,
                ])
                .await?,
            )
        };
        let labels: Value = serde_json::from_str(&raw)?;
        ensure!(
            recorded.as_ref().is_none_or(|old| old == &ids)
                && self.labels().iter().all(|l| {
                    let (k, v) = l.split_once('=').unwrap();
                    labels[k] == v
                }),
            "dependency ownership mismatch"
        );
        Ok(Some(ids))
    }
    async fn members(net: &str) -> Result<Vec<String>> {
        let output = docker(&[
            "network",
            "inspect",
            "--format",
            "{{range $id, $_ := .Containers}}{{$id}} {{end}}",
            net,
        ])
        .await?;
        Ok(output.split_whitespace().map(str::to_owned).collect())
    }
    pub(super) async fn remove(&self) -> Result<()> {
        let net = self.lookup(true).await?;
        let container = self.lookup(false).await?;
        if let Some(net) = &net {
            ensure!(
                Self::members(net)
                    .await?
                    .iter()
                    .all(|c| Some(c) == container.as_ref()),
                "dependency network still in use"
            );
        }
        if let Some(c) = container {
            docker(&["rm", "-fv", &c]).await?;
        }
        if let Some(n) = net {
            docker(&["network", "rm", &n]).await?;
        }
        Ok(())
    }
    async fn started(&self, c: &str) -> Result<String> {
        let output = docker(&[
            "inspect",
            "--type",
            "container",
            "--format",
            "{{.Image}} {{.State.Running}} {{.State.StartedAt}}",
            c,
        ])
        .await?;
        Ok(output
            .strip_prefix(&format!("{} true ", self.saved.image_id))
            .context("dependency identity changed")?
            .to_owned())
    }
    pub(crate) async fn verify(&self) -> Result<()> {
        let net = self.lookup(true).await?.context("missing network")?;
        let pg = self.lookup(false).await?.context("missing container")?;
        ensure!(
            Self::members(&net).await? == [pg.clone()]
                && self.started(&pg).await? == self.started_at,
            "unexpected network member or restarted container"
        );
        self.health(&pg).await
    }
    async fn health(&self, c: &str) -> Result<()> {
        match self.saved.definition.template {
            Template::Postgres => ensure!(
                docker(&[
                    "exec",
                    "--user",
                    "postgres",
                    c,
                    "psql",
                    "-X",
                    "-h",
                    "127.0.0.1",
                    "-U",
                    "dt",
                    "-d",
                    "dt",
                    "-Atqc",
                    "SELECT 1"
                ])
                .await?
                    == "1",
                "postgres not ready"
            ),
            Template::RedisCache => ensure!(
                docker(&["exec", c, "redis-cli", "--raw", "PING"]).await? == "PONG",
                "redis not ready"
            ),
        }
        Ok(())
    }
    pub(super) async fn provision(&self) -> Result<(String, String, String)> {
        let labels = self.labels();
        let name = format!("{}-{}", self.id, self.generation);
        let mut args = vec!["network", "create", "--internal"];
        for label in &labels {
            args.extend(["--label", label]);
        }
        args.push(&name);
        let network = docker(&args).await?;
        ensure!(id(&network), "invalid network id");
        let template = self.saved.definition.template;
        let [mem, cpu] = template.cost().docker_limits();
        let mut args = vec![
            "run",
            "-d",
            "--pull=never",
            "--network",
            &network,
            "--network-alias",
            template.binding(),
            "--security-opt=no-new-privileges",
            "--pids-limit=128",
            "--log-driver=none",
            &mem,
            &cpu,
        ];
        for label in &labels {
            args.extend(["--label", label]);
        }
        let image = self.saved.image_id.as_str();
        match template {
            Template::Postgres => args.extend([
                "--tmpfs",
                "/var/lib/postgresql/data:rw,size=320m",
                "-e",
                "POSTGRES_USER=dt",
                "-e",
                "POSTGRES_PASSWORD=dt",
                "-e",
                "PGPASSWORD=dt",
                "-e",
                "POSTGRES_DB=dt",
                image,
            ]),
            Template::RedisCache => args.extend([
                "--tmpfs",
                "/data:rw,size=64m",
                image,
                "redis-server",
                "--save",
                "",
                "--appendonly",
                "no",
                "--maxmemory",
                "96mb",
            ]),
        }
        let container = docker(&args).await?;
        ensure!(id(&container), "invalid container id");
        for _ in 0..45 {
            if self.health(&container).await.is_ok() {
                let started = self.started(&container).await?;
                return Ok((network, container, started));
            }
            if crate::now() >= self.expires {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        anyhow::bail!("dependency readiness deadline")
    }
    // Fixed observations only. Never pass model SQL or Redis commands.
    pub(super) async fn observe(&self, object: &str) -> Result<Value> {
        ensure!(
            !object.is_empty()
                && object.len() <= 63
                && object
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            "invalid object name"
        );
        let c = self.container.as_deref().context("missing dependency")?;
        let (metric, result) = match self.saved.definition.template {
            Template::Postgres => {
                let sql = format!(
                    "BEGIN READ ONLY; SET LOCAL statement_timeout='5s'; SELECT count(*) FROM public.\"{object}\"; COMMIT"
                );
                (
                    "rows",
                    docker(&[
                        "exec",
                        "--user",
                        "postgres",
                        c,
                        "psql",
                        "-X",
                        "-U",
                        "dt",
                        "-d",
                        "dt",
                        "-v",
                        "ON_ERROR_STOP=1",
                        "-Atqc",
                        &sql,
                    ])
                    .await?,
                )
            }
            Template::RedisCache => (
                "exists",
                docker(&["exec", c, "redis-cli", "--raw", "EXISTS", object]).await?,
            ),
        };
        Ok(
            json!({"at":crate::now(),"generation":self.generation,"object":object,"metric":metric,"value":result.parse::<u64>()?}),
        )
    }
}
