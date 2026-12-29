//! Carry only dt.semantic/v1 over the existing authenticated worker connection.
//! The private Joern socket has a different credential and no TCP listener.
use axum::{
    Json,
    body::Body,
    extract::Request,
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::TryStreamExt;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Owner {
    principal_id: String,
    story_id: String,
    scope_key: String,
    multi_user: bool,
    role: String,
}

fn trusted_owner(value: &str) -> bool {
    if value.len() > 4096 {
        return false;
    }
    let Ok(bytes) = URL_SAFE_NO_PAD.decode(value) else {
        return false;
    };
    let Ok(o) = serde_json::from_slice::<Owner>(&bytes) else {
        return false;
    };
    o.multi_user
        && o.role == "user"
        && o.principal_id == "lab-ui"
        && !o.story_id.is_empty()
        && o.story_id.len() <= 160
        && o.scope_key == crate::digest(format!("{}\0{}", o.principal_id, o.story_id))[..32]
}

fn job(id: &str) -> bool {
    let Some((key, ticket)) = id.split_once('-') else {
        return false;
    };
    (32..=64).contains(&key.len())
        && (16..=32).contains(&ticket.len())
        && key
            .bytes()
            .chain(ticket.bytes())
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn allowed(method: &Method, path: &str) -> bool {
    match (
        method.as_str(),
        path.split('/').collect::<Vec<_>>().as_slice(),
    ) {
        ("GET", ["", "v1", "info"]) | ("POST", ["", "v1", "jobs" | "queries"]) => true,
        ("GET", ["", "v1", "jobs", id] | ["", "v1", "jobs", id, "projection" | "result"])
        | ("POST", ["", "v1", "jobs", id, "cancel"]) => job(id),
        _ => false,
    }
}

pub(crate) fn unavailable() -> Response {
    (StatusCode::SERVICE_UNAVAILABLE,Json(json!({"error":{"code":"DT_SEMANTIC_UNAVAILABLE",
        "message":"PC semantic worker unavailable. Check SSH and run ./executor semantic on the paired PC."}}))).into_response()
}

// Both hops use a fixed transport and replace authentication. Never pass an
// incoming URL, arbitrary headers, redirects or a request to another worker API.
pub(crate) async fn forward(
    req: Request,
    prefix: &str,
    client: &reqwest::Client,
    base: &str,
    secret: &str,
) -> Response {
    let Some(path) = req.uri().path().strip_prefix(prefix) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if req.uri().query().is_some() || !allowed(req.method(), path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some(owner) = req
        .headers()
        .get("x-dt-owner")
        .and_then(|v| v.to_str().ok())
        .filter(|v| trusted_owner(v))
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let ndjson = path.ends_with("/projection") || path.ends_with("/result");
    let mut request = client
        .request(req.method().clone(), format!("{base}{path}"))
        .bearer_auth(secret)
        .header("x-dt-owner", owner)
        .timeout(Duration::from_secs(1800));
    if matches!(path, "/v1/jobs" | "/v1/queries") {
        let upload = path == "/v1/jobs";
        let mut left: usize = if upload { 1 << 30 } else { 65536 };
        let body = req
            .into_body()
            .into_data_stream()
            .map_err(std::io::Error::other)
            .and_then(move |chunk| {
                let ok = left.checked_sub(chunk.len());
                left = ok.unwrap_or(0);
                std::future::ready(
                    ok.map(|_| chunk)
                        .ok_or_else(|| std::io::Error::other("semantic upload limit")),
                )
            });
        request = request
            .header(
                "content-type",
                if upload {
                    "application/x-ndjson"
                } else {
                    "application/json"
                },
            )
            .body(reqwest::Body::wrap_stream(body));
    }
    let Ok(res) = request.send().await else {
        return unavailable();
    };
    if res.status().is_redirection()
        || res.status() == StatusCode::NOT_FOUND && !res.headers().contains_key("content-type")
    {
        return unavailable();
    }
    let stream = res.status().is_success() && ndjson;
    Response::builder()
        .status(res.status())
        .header(
            "content-type",
            if stream {
                "application/x-ndjson"
            } else {
                "application/json"
            },
        )
        .body(Body::from_stream(res.bytes_stream()))
        .unwrap()
}

#[cfg(unix)]
pub(crate) async fn worker(req: Request, home: &std::path::Path) -> Response {
    use std::os::unix::fs::FileTypeExt;
    let dir = home.join("semantic");
    let socket = dir.join("socket/joern.sock");
    if !socket
        .symlink_metadata()
        .is_ok_and(|s| s.file_type().is_socket())
    {
        return unavailable();
    }
    let Ok(key) = std::fs::read_to_string(dir.join("token")) else {
        return unavailable();
    };
    if !crate::id(key.trim()) {
        return unavailable();
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .unix_socket(socket)
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return unavailable();
    };
    forward(req, "/v1/semantic", &client, "http://localhost", key.trim()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_protocol_and_owners() {
        let id = format!("{}-{}", crate::nonce(), &crate::nonce()[..32]);
        assert!(allowed(&Method::POST, "/v1/jobs"));
        assert!(allowed(&Method::POST, &format!("/v1/jobs/{id}/cancel")));
        assert!(allowed(&Method::GET, &format!("/v1/jobs/{id}/projection")));
        for path in [
            "/v1/jobs/../info",
            "/v1/jobs/%2e%2e/result",
            "/v1/run",
            "//host/v1/info",
            "/v1/jobs/bad",
            "/v1/queries",
        ] {
            assert!(!allowed(&Method::GET, path));
        }
        let mut owner = json!({"principalId":"lab-ui","storyId":"a","scopeKey":&crate::digest("lab-ui\0a")[..32],"role":"user","multiUser":true});
        let encode = |o: &serde_json::Value| URL_SAFE_NO_PAD.encode(o.to_string());
        assert!(trusted_owner(&encode(&owner)));
        owner["role"] = json!("admin");
        assert!(!trusted_owner(&encode(&owner)));
        owner["role"] = json!("user");
        owner["storyId"] = json!("other");
        assert!(!trusted_owner(&encode(&owner)));
    }
}
