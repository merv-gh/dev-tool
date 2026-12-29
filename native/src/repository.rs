//! Ephemeral repository settings for a trusted Gradle job. The only wire
//! source is the laptop configuration, never the workspace or MCP arguments.
use crate::Tool;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Repository {
    pub properties: BTreeMap<String, String>,
    pub env: BTreeMap<String, String>,
}

fn allowed(name: &str) -> bool {
    let key = name.to_ascii_lowercase().replace(['_', '-', '.'], "");
    [
        "nexus",
        "artifactory",
        "repo",
        "repository",
        "maven",
        "mavenrepo",
        "mavenrepository",
        "nexusrepo",
        "nexusrepository",
        "mavenmirror",
        "gradlerepo",
    ]
    .iter()
    .any(|prefix| {
        key.strip_prefix(prefix).is_some_and(|field| {
            matches!(
                field,
                "url"
                    | "uri"
                    | "host"
                    | "port"
                    | "baseurl"
                    | "releasesurl"
                    | "snapshotsurl"
                    | "user"
                    | "username"
                    | "login"
                    | "password"
                    | "passwd"
                    | "pass"
                    | "token"
                    | "apikey"
                    | "accesstoken"
            )
        })
    })
}
impl Repository {
    pub fn values(&self) -> impl Iterator<Item = &String> {
        self.properties.values().chain(self.env.values())
    }
    pub fn validate(&self, tool: Tool, network: bool) -> Result<()> {
        ensure!(
            tool == Tool::Gradle && network,
            "Gradle repository requires the laptop network"
        );
        ensure!(
            (1..=64).contains(&(self.properties.len() + self.env.len()))
                && self.values().map(String::len).sum::<usize>() <= 32768,
            "invalid Gradle repository size"
        );
        for (k, v) in self.properties.iter().chain(&self.env) {
            ensure!(
                allowed(k)
                    && k.len() <= 96
                    && k.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                    && !v.is_empty()
                    && v.len() <= 4096
                    && !v.chars().any(char::is_control),
                "invalid Gradle repository property"
            );
        }
        ensure!(
            self.env.keys().all(
                |k| k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && k.as_bytes()[0].is_ascii_alphabetic()
            ),
            "invalid repository variable"
        );
        Ok(())
    }

    // One assignment per line, followed by a blank line and a Java properties
    // stream. No value is parsed as shell source or put on the Docker CLI.
    pub fn input(&self) -> Vec<u8> {
        use std::fmt::Write;
        let mut out = String::new();
        for (k, v) in &self.env {
            writeln!(out, "{k}={v}").unwrap();
        }
        out.push('\n');
        for (k, v) in &self.properties {
            write!(out, "{k}=").unwrap();
            for c in v.encode_utf16() {
                if (33..=126).contains(&c) && c != 92 {
                    out.push(c as u8 as char)
                } else {
                    write!(out, "\\u{c:04x}").unwrap();
                }
            }
            out.push('\n');
        }
        out.into_bytes()
    }
}

// Keep only the normal wrapper and dependency caches. Use an unprivileged,
// per-container tmpfs for the Gradle home, properties and daemon logs.
pub const BOOT: &str = r#"set -eu
umask 077
while IFS= read -r setting; do
    [ -n "$setting" ] || break
    export "$setting"
done
unset setting
cat > "$GRADLE_USER_HOME/gradle.properties"
for d in caches wrapper; do
    mkdir -p "/cache/gradle/$d"
    ln -s "/cache/gradle/$d" "$GRADLE_USER_HOME/$d"
done
exec "$@""#;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_repository_keys_and_gradle_network_jobs() {
        let mut r = Repository {
            env: BTreeMap::from([("NEXUS_USER".into(), "example".into())]),
            properties: BTreeMap::from([("nexusPassword".into(), " a=é\\b".into())]),
        };
        assert!(r.validate(Tool::Node, true).is_err());
        assert!(r.validate(Tool::Gradle, false).is_err());
        r.validate(Tool::Gradle, true).unwrap();
        assert_eq!(
            String::from_utf8(r.input()).unwrap(),
            "NEXUS_USER=example\n\nnexusPassword=\\u0020a=\\u00e9\\u005cb\n"
        );
        for (k, v) in [
            ("PATH", "x"),
            ("org.gradle.jvmargs", "x"),
            ("DT_WORKER_TOKEN", "x"),
            ("nexusToken", "x\nPATH=y"),
        ] {
            r.env = BTreeMap::from([(k.into(), v.into())]);
            assert!(r.validate(Tool::Gradle, true).is_err());
        }
    }
}
