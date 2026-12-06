use crate::app_paths::detect_accio_client_path;
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AccioConfig {
    #[serde(default = "default_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default = "default_bridge_port")]
    pub bridge_port: u16,
    #[serde(default = "default_official_gateway")]
    pub official_gateway: String,
    #[serde(default)]
    pub fallback_official: bool,
    #[serde(default = "default_true")]
    pub prevent_official_leak: bool,
    #[serde(default = "default_true")]
    pub auto_start_bridge: bool,
    #[serde(default)]
    pub cached_models: Vec<String>,
    /// `base_url||api_key` 指纹，用于避免把上一把 Key 的模型缓存误用到新 Key。
    #[serde(default)]
    pub cached_models_fingerprint: String,
    /// 受管生图模型。为空表示未配置，禁止静默使用昂贵默认模型。
    #[serde(default)]
    pub image_model: String,
}

fn default_base_url() -> String {
    "https://bob-api.com/".to_string()
}

fn default_model() -> String {
    "glm-5.3".to_string()
}

fn default_bridge_port() -> u16 {
    8787
}

fn default_official_gateway() -> String {
    "https://phoenix-gw.alibaba.com".to_string()
}

/// Business cookies and authorization may only be forwarded to this official origin.
pub fn validate_official_gateway(value: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(value.trim()).map_err(|_| "官方网关地址无效".to_string())?;
    if url.scheme() != "https"
        || url.host_str() != Some("phoenix-gw.alibaba.com")
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("官方网关仅允许 https://phoenix-gw.alibaba.com".to_string());
    }
    Ok(url)
}

/// 防官方泄露开启时仍允许透传至官方网关的账号/元数据接口（登录态、团队、Agent 同步、技能、插件、
/// 功能开关、模型目录等）。它们不触发模型推理、不消耗 i 豆，但被拦截会导致 Accio 无法正常运行。
/// 模型推理、Embedding、生图、MCP 等计费路径由 Bridge 本地接管，未列入此表的路径一律阻断。
const OFFICIAL_METADATA_PREFIXES: &[&str] = &[
    "/api/auth/",
    "/api/meta/sync/",
    "/api/tool/featureFlag/",
    "/api/team/",
    "/api/agent-team/",
    "/api/agent-hub/",
    "/api/invitation/",
    "/api/channel/",
    "/api/skill/",
    "/api/plugin/",
    "/api/onboarding/",
    "/api/heartbeat/",
];
const OFFICIAL_METADATA_PATHS: &[&str] = &[
    "/api/media/catalog",
    "/api/video/models",
    "/api/llm/subAgent/routing",
];

/// 判断路径是否属于可透传的官方元数据接口。仅接受由字母、数字、`/`、`-`、`_` 组成的路径，
/// 拒绝 `..`、百分号编码等可被 URL 规范化改写到计费接口的形式。
pub fn is_official_metadata_path(path_and_query: &str) -> bool {
    let path = path_and_query
        .split_once('?')
        .map_or(path_and_query, |(path, _)| path);
    if !path
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
        || path.contains("//")
    {
        return false;
    }
    OFFICIAL_METADATA_PATHS.contains(&path)
        || OFFICIAL_METADATA_PREFIXES
            .iter()
            .any(|prefix| path.len() > prefix.len() && path.starts_with(prefix))
}

pub fn official_request_url(config: &AccioConfig, path: &str) -> Result<reqwest::Url, String> {
    if config.prevent_official_leak && !is_official_metadata_path(path) {
        return Err("防官方泄露已开启，已阻止官方网关转发".to_string());
    }
    let origin = validate_official_gateway(&config.official_gateway)?;
    if !path.starts_with('/') || path.starts_with("//") || path.contains('\\') {
        return Err("官方网关请求路径无效".to_string());
    }
    let target = reqwest::Url::parse(&format!(
        "{}{}",
        origin.as_str().trim_end_matches('/'),
        path
    ))
    .map_err(|_| "官方网关请求路径无效".to_string())?;
    if target.origin() != origin.origin() || target.fragment().is_some() {
        return Err("官方网关请求目标无效".to_string());
    }
    Ok(target)
}

fn default_true() -> bool {
    true
}

/// 规整并去除 Base URL 结尾的斜杠与重复 /v1，避免生成 /v1/v1/... 路径
pub fn clean_base_url(url: &str) -> &str {
    let trimmed = url.trim().trim_end_matches('/');
    trimmed.strip_suffix("/v1").unwrap_or(trimmed)
}

pub fn model_source_fingerprint(base_url: &str, api_key: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(b"ai-helper.accio.model-cache.v1");
    hasher.update(clean_base_url(base_url).as_bytes());
    hasher.update([0u8]);
    hasher.update(api_key.trim().as_bytes());
    format!("{:x}", hasher.finalize())
}

impl Default for AccioConfig {
    fn default() -> Self {
        Self {
            base_url: default_base_url(),
            api_key: String::new(),
            model: default_model(),
            bridge_port: default_bridge_port(),
            official_gateway: default_official_gateway(),
            fallback_official: false,
            prevent_official_leak: true,
            auto_start_bridge: true,
            cached_models: Vec::new(),
            cached_models_fingerprint: String::new(),
            image_model: String::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AccioUIConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub bridge_port: u16,
    pub official_gateway: String,
    pub fallback_official: bool,
    pub prevent_official_leak: bool,
    pub auto_start_bridge: bool,
    pub cached_models: Vec<String>,
    pub image_model: String,
    pub config_exists: bool,
    pub config_path: String,
    pub is_installed: bool,
    pub app_path: Option<String>,
    pub bridge_running: bool,
    pub actual_port: Option<u16>,
}

pub fn get_accio_config_path() -> Result<PathBuf, AppError> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::ConfigNotFound("无法获取用户主目录".to_string()))?;
    Ok(home.join(".bob-work").join("accio_config.json"))
}

pub fn load_accio_config() -> AccioConfig {
    let Ok(path) = get_accio_config_path() else {
        return AccioConfig::default();
    };
    if !path.exists() {
        return AccioConfig::default();
    }
    match std::fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
        Err(_) => AccioConfig::default(),
    }
}

pub fn merge_config_update(
    payload: serde_json::Value,
    existing: &AccioConfig,
) -> Result<AccioConfig, AppError> {
    let has_image_model = payload.get("image_model").is_some();
    let mut config: AccioConfig = serde_json::from_value(payload)?;
    if !has_image_model {
        config.image_model = existing.image_model.clone();
    }
    Ok(config)
}

pub fn save_accio_config(config: &AccioConfig) -> Result<(), AppError> {
    validate_official_gateway(&config.official_gateway).map_err(AppError::Other)?;
    crate::credential_policy::validate_key_destination(
        &config.api_key,
        &config.base_url,
        &crate::credential_policy::default_managed_origins(),
        crate::credential_policy::loopback_http_allowed(),
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    let path = get_accio_config_path()?;
    crate::reset::with_config_write(|| save_accio_config_unlocked(config, &path))
}

pub(crate) fn save_accio_config_at_generation(
    config: &AccioConfig,
    generation: u64,
) -> Result<(), AppError> {
    validate_official_gateway(&config.official_gateway).map_err(AppError::Other)?;
    crate::credential_policy::validate_key_destination(
        &config.api_key,
        &config.base_url,
        &crate::credential_policy::default_managed_origins(),
        crate::credential_policy::loopback_http_allowed(),
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    let path = get_accio_config_path()?;
    crate::reset::with_config_write_at_generation(generation, || {
        save_accio_config_unlocked(config, &path)
    })
}

pub(crate) fn save_accio_config_unlocked(
    config: &AccioConfig,
    path: &std::path::Path,
) -> Result<(), AppError> {
    validate_official_gateway(&config.official_gateway).map_err(AppError::Other)?;
    crate::credential_policy::validate_key_destination(
        &config.api_key,
        &config.base_url,
        &crate::credential_policy::default_managed_origins(),
        crate::credential_policy::loopback_http_allowed(),
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    let content = serde_json::to_string_pretty(config)?;
    // AI Helper owns this file and reset deletes it outright, so no reset
    // snapshot is taken (it would only duplicate the plaintext API key).
    crate::safe_fs::with_file_lock(path, || {
        crate::safe_fs::atomic_write_locked(path, content.as_bytes())
    })
}

pub fn get_accio_ui_config(bridge_running: bool, actual_port: Option<u16>) -> AccioUIConfig {
    let config = load_accio_config();
    let config_path = get_accio_config_path()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "~/.bob-work/accio_config.json".to_string());
    let config_exists = get_accio_config_path().map(|p| p.exists()).unwrap_or(false);

    let detected = detect_accio_client_path();

    AccioUIConfig {
        base_url: config.base_url,
        api_key: config.api_key,
        model: config.model,
        bridge_port: config.bridge_port,
        official_gateway: config.official_gateway,
        fallback_official: config.fallback_official,
        prevent_official_leak: config.prevent_official_leak,
        auto_start_bridge: config.auto_start_bridge,
        cached_models: config.cached_models,
        image_model: config.image_model,
        config_exists,
        config_path,
        is_installed: detected.exists,
        app_path: if detected.exists {
            Some(detected.path)
        } else {
            None
        },
        bridge_running,
        actual_port,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_gateway_rejects_untrusted_credential_destinations() {
        assert!(validate_official_gateway("https://phoenix-gw.alibaba.com").is_ok());
        assert!(validate_official_gateway("https://phoenix-gw.alibaba.com:443/").is_ok());
        for value in [
            "http://phoenix-gw.alibaba.com",
            "https://phoenix-gw.alibaba.com.evil.example",
            "https://phoenix-gw.alibaba.com@evil.example",
            "https://user@phoenix-gw.alibaba.com",
            "https://phoenix-gw.alibaba.com:8443",
            "https://phoenix-gw.alibaba.com/custom",
            "https://phoenix-gw.alibaba.com?redirect=evil",
            "https://phoenix-gw.alibaba.com/#fragment",
        ] {
            assert!(validate_official_gateway(value).is_err(), "{value}");
        }
    }

    #[test]
    fn official_forwarding_checks_protection_destination_and_path() {
        let mut config = AccioConfig::default();
        assert!(official_request_url(&config, "/api/test").is_err());
        config.prevent_official_leak = false;
        assert_eq!(
            official_request_url(&config, "/api/test?q=1")
                .unwrap()
                .as_str(),
            "https://phoenix-gw.alibaba.com/api/test?q=1"
        );
        for path in [
            "//evil.example/test",
            "@evil.example",
            "/\\evil.example",
            "/x#fragment",
        ] {
            assert!(official_request_url(&config, path).is_err(), "{path}");
        }
        config.official_gateway = "https://evil.example".into();
        assert!(official_request_url(&config, "/api/test").is_err());
    }

    #[test]
    fn leak_protection_still_allows_account_metadata() {
        let config = AccioConfig::default();
        assert!(config.prevent_official_leak);
        for path in [
            "/api/auth/userinfo",
            "/api/meta/sync/probe",
            "/api/tool/featureFlag/evaluate",
            "/api/skill/load?x=1",
            "/api/media/catalog",
            "/api/llm/subAgent/routing",
        ] {
            assert_eq!(
                official_request_url(&config, path).unwrap().path(),
                path.split('?').next().unwrap(),
                "{path}"
            );
        }
        for path in [
            "/api/adk/llm/generateContent",
            "/api/llm/config/v2",
            "/api/tool/rlab/call",
            "/api/mcp/proxy",
            "/api/image/generate",
            "/api/auth/",
            "/api/auth/../adk/llm",
            "/api/auth/%2e%2e/adk/llm",
            "/api/auth//x",
            "/api/media/catalog/x",
        ] {
            assert!(official_request_url(&config, path).is_err(), "{path}");
        }
    }

    #[test]
    fn explicitly_empty_image_model_disables_images() {
        let existing = AccioConfig {
            image_model: "test-image-model".into(),
            ..Default::default()
        };
        let config =
            merge_config_update(serde_json::json!({ "image_model": "" }), &existing).unwrap();
        assert!(config.image_model.is_empty());
    }

    #[test]
    fn legacy_payload_without_image_model_preserves_it() {
        let existing = AccioConfig {
            image_model: "test-image-model".into(),
            ..Default::default()
        };
        let config =
            merge_config_update(serde_json::json!({ "model": "test-text-model" }), &existing)
                .unwrap();
        assert_eq!(config.image_model, existing.image_model);
    }
}
