//! Finds the latest release manifest of the private repository. Failures are reduced to a category and,
//! at most, a status code: response bodies and the token are never logged or shown.

// The periodic update check that consumes this lookup is wired in a later step.
#![allow(dead_code)]

use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, USER_AGENT};
use serde::Deserialize;

const LATEST_RELEASE_URL: &str = "https://api.github.com/repos/lighters/Dailybot/releases/latest";
const MANIFEST_ASSET: &str = "latest.json";
const GITHUB_JSON: &str = "application/vnd.github+json";
const CLIENT_NAME: &str = "Dailybot-desktop";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedError {
    NoToken,
    Unauthorized,
    Network,
    NotFound,
    BadManifest,
}

pub fn status_message(error: &FeedError) -> &'static str {
    match error {
        FeedError::NoToken => "自动更新未设置",
        FeedError::Unauthorized => "更新令牌无效或已过期，请在更新设置中重新填写",
        FeedError::Network => "无法连接 GitHub，稍后自动重试",
        FeedError::NotFound => "还没有发布的版本",
        FeedError::BadManifest => "更新信息格式错误",
    }
}

pub fn classify_status(code: u16) -> Option<FeedError> {
    match code {
        200..=299 => None,
        401 | 403 => Some(FeedError::Unauthorized),
        404 => Some(FeedError::NotFound),
        _ => Some(FeedError::Network),
    }
}

/// Repeating the same failure on every scheduled check must not repeat the notification.
pub fn should_notify(previous: Option<&FeedError>, next: &FeedError) -> bool {
    previous != Some(next)
}

#[derive(Deserialize)]
struct Release {
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    url: String,
}

pub fn manifest_asset_url(release_json: &str) -> Result<String, FeedError> {
    let release: Release = serde_json::from_str(release_json).map_err(|_| FeedError::BadManifest)?;
    release
        .assets
        .into_iter()
        .find(|asset| asset.name == MANIFEST_ASSET)
        .map(|asset| asset.url)
        .ok_or(FeedError::BadManifest)
}

pub async fn latest_manifest_url(token: &str) -> Result<String, FeedError> {
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| FeedError::Network)?;
    let response = client
        .get(LATEST_RELEASE_URL)
        .header(ACCEPT, GITHUB_JSON)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .header(USER_AGENT, CLIENT_NAME)
        .send()
        .await
        .map_err(|_| FeedError::Network)?;
    if let Some(error) = classify_status(response.status().as_u16()) {
        return Err(error);
    }
    let body = response.text().await.map_err(|_| FeedError::Network)?;
    manifest_asset_url(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_maps_401_and_403_to_unauthorized() {
        assert_eq!(classify_status(401), Some(FeedError::Unauthorized));
        assert_eq!(classify_status(403), Some(FeedError::Unauthorized));
    }

    #[test]
    fn classify_maps_404_to_not_found() {
        assert_eq!(classify_status(404), Some(FeedError::NotFound));
    }

    #[test]
    fn classify_accepts_2xx_and_treats_other_codes_as_network() {
        assert_eq!(classify_status(200), None);
        assert_eq!(classify_status(502), Some(FeedError::Network));
    }

    #[test]
    fn manifest_asset_url_picks_latest_json() {
        let release = r#"{"assets":[{"name":"Dailybot.dmg","url":"https://api.github.com/a/1"},
            {"name":"latest.json","url":"https://api.github.com/a/2"}]}"#;
        assert_eq!(
            manifest_asset_url(release),
            Ok("https://api.github.com/a/2".to_string())
        );
    }

    #[test]
    fn manifest_asset_url_without_asset_is_bad_manifest() {
        let release = r#"{"assets":[{"name":"Dailybot.dmg","url":"https://api.github.com/a/1"}]}"#;
        assert_eq!(manifest_asset_url(release), Err(FeedError::BadManifest));
        assert_eq!(manifest_asset_url("not json"), Err(FeedError::BadManifest));
    }

    #[test]
    fn same_error_twice_notifies_once() {
        assert!(should_notify(None, &FeedError::Network));
        assert!(!should_notify(Some(&FeedError::Network), &FeedError::Network));
        assert!(should_notify(Some(&FeedError::Network), &FeedError::Unauthorized));
    }

    #[test]
    fn every_error_has_a_chinese_status_message() {
        assert_eq!(status_message(&FeedError::NoToken), "自动更新未设置");
        assert!(status_message(&FeedError::Unauthorized).contains("重新填写"));
    }
}
