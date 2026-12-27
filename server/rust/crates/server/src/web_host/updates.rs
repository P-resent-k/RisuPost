//! Version notices for the signed-in, self-hosted web edition. Only the
//! server contacts GitHub, so a private browser origin stays private.
use crate::app_shell::{parse_core_semver, RELEASE_REPO_RAW};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

type Release = Result<String, StatusCode>;
const MAX_BYTES: usize = 1024 * 1024;

#[derive(Clone, Default)]
pub(super) struct ReleaseCache(Arc<Mutex<Option<(Instant, Release)>>>);

impl ReleaseCache {
    async fn latest(&self, fetch: impl Future<Output = Release>) -> Release {
        // Separate from the storage queue. Concurrent tabs share one request.
        let mut cache = self.0.lock().await;
        if let Some((expires, value)) = cache.as_ref() {
            if Instant::now() < *expires {
                return value.clone();
            }
        }
        let value = fetch.await;
        let ttl = match &value {
            Ok(_) => 5 * 60,
            Err(status) if *status == StatusCode::TOO_MANY_REQUESTS => 15 * 60,
            Err(_) => 30,
        };
        *cache = Some((Instant::now() + Duration::from_secs(ttl), value.clone()));
        value
    }

    pub(super) async fn response(&self) -> Response {
        let headers = [("cache-control", "private, no-store")];
        match self.latest(fetch_release()).await {
            Ok(version) => (headers, Json(json!({ "version": version }))).into_response(),
            Err(status) => (status, headers).into_response(),
        }
    }
}

fn stable_version(bytes: &[u8]) -> Option<String> {
    let item: Value = serde_json::from_slice(bytes).ok()?;
    if item["draft"] != false || item["prerelease"] != false {
        return None;
    }
    let (major, minor, patch) = parse_core_semver(item["tag_name"].as_str()?)?;
    Some(format!("{major}.{minor}.{patch}"))
}

async fn fetch_release() -> Release {
    let failed = StatusCode::BAD_GATEWAY;
    let repo = RELEASE_REPO_RAW.trim();
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .user_agent("RisuPost-Web")
        .build()
        .map_err(|_| failed)?;
    let mut res = client
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/latest"
        ))
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| failed)?;
    match res.status().as_u16() {
        200 => {}
        403 | 429 => return Err(StatusCode::TOO_MANY_REQUESTS),
        _ => return Err(failed),
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| failed)? {
        if chunk.len() > MAX_BYTES - body.len() {
            return Err(failed);
        }
        body.extend_from_slice(&chunk);
    }
    stable_version(&body).ok_or(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_published_stable_version_numbers() {
        let mut release = json!({
            "draft": false, "prerelease": false, "tag_name": "v1.10.2",
            "html_url": "https://other.invalid/", "body": "unused"
        });
        let version = |v: &Value| stable_version(&serde_json::to_vec(v).unwrap());
        assert_eq!(version(&release).as_deref(), Some("1.10.2"));
        for key in ["draft", "prerelease"] {
            release[key] = true.into();
            assert_eq!(version(&release), None);
            release[key] = Value::Null;
            assert_eq!(version(&release), None);
            release[key] = false.into();
        }
        for tag in ["v01.2.3", "1.2", "v2.0.0-rc.1", "v2.0.0/redirect", "bad"] {
            release["tag_name"] = tag.into();
            assert_eq!(version(&release), None);
        }
        assert_eq!(stable_version(b"<html>"), None);
    }

    #[tokio::test]
    async fn tabs_share_success_and_back_off_on_failure() {
        for value in [Ok("1.6.1".to_owned()), Err(StatusCode::BAD_GATEWAY)] {
            let cache = ReleaseCache::default();
            let tab = cache.clone();
            let (a, b) = tokio::join!(
                biased;
                cache.latest(async {
                    tokio::task::yield_now().await;
                    value.clone()
                }),
                tab.latest(async { panic!("duplicate request") })
            );
            assert_eq!(a, value);
            assert_eq!(b, value);
            cache.0.lock().await.as_mut().unwrap().0 = Instant::now();
            assert_eq!(
                tab.latest(async { Ok("1.7.0".into()) }).await.unwrap(),
                "1.7.0"
            );
        }
    }
}
