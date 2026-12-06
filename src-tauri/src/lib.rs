use tauri::Manager;

mod accio;
mod account_cache;
mod agent_runtime;
mod api_test;
mod app_paths;
mod auth;
mod autostart;
mod claude;
mod codex;
mod credential_policy;
mod cursor;
mod deepseek_harness;
mod env_conflicts;
mod error;
mod feedback;
mod image_fetch;
mod installer_download;
mod instance_auth;
#[cfg(target_os = "macos")]
mod macos_updater;
mod model_fetch;
mod model_limits;
mod network;
mod paid_request;
mod process_manager;
mod reset;
mod safe_fs;
mod secret_storage;
mod skills;
mod tray;
mod update_trust;
mod updater;
mod workbuddy;

#[tauri::command]
fn get_credential_status(
    api_key: String,
    destination: String,
) -> credential_policy::CredentialStatus {
    credential_policy::credential_status(&api_key, &destination)
}

#[tauri::command]
fn confirm_credential_destination(
    api_key: String,
    destination: String,
) -> Result<credential_policy::CredentialStatus, String> {
    credential_policy::confirm_key_destination(&api_key, &destination)?;
    Ok(credential_policy::credential_status(&api_key, &destination))
}

#[tauri::command]
fn get_auto_start_status() -> Result<bool, String> {
    autostart::get_auto_start_status()
}

#[tauri::command]
fn set_auto_start_status(enabled: bool) -> Result<(), String> {
    autostart::set_auto_start_status(enabled)
}

#[tauri::command]
fn exit_app(app_handle: tauri::AppHandle) {
    app_handle.exit(0);
}

#[tauri::command]
fn get_app_paths() -> app_paths::AppPathsConfig {
    app_paths::load_app_paths()
}

#[tauri::command]
fn save_app_paths(config: app_paths::AppPathsConfig) -> Result<(), error::AppError> {
    app_paths::save_app_paths(&config)
}

/// 在阻塞线程池中执行进程扫描、路径探测、大文件读写等耗时同步逻辑。
///
/// Tauri 的同步命令运行在主线程上，长时间占用会让 WebView 窗口整体卡死
/// （按钮点击无响应、倒计时停止刷新）。
async fn run_blocking<T, F>(task: F) -> Result<T, String>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|e| format!("后台任务执行异常: {}", e))
}

#[tauri::command]
async fn detect_app_path(app_type: String) -> Result<app_paths::DetectedPathInfo, String> {
    run_blocking(move || match app_type.as_str() {
        "claude" => Ok(app_paths::detect_claude_cli_path()),
        "codex" => Ok(app_paths::detect_codex_cli_path()),
        "chatgpt" => Ok(app_paths::detect_chatgpt_client_path()),
        "workbuddy" => Ok(app_paths::detect_workbuddy_client_path()),
        "acciowork" => Ok(app_paths::detect_accio_client_path()),
        "cursor" => Ok(app_paths::detect_cursor_client_path()),
        "dsh" => Ok(app_paths::detect_dsh_client_path()),
        _ => Err(format!("未知应用类型: {}", app_type)),
    })
    .await?
}

#[tauri::command]
async fn detect_all_app_paths() -> Result<Vec<app_paths::DetectedPathInfo>, String> {
    run_blocking(app_paths::detect_all_app_paths).await
}

#[tauri::command]
fn browse_app_path(app_type: String) -> Result<Option<String>, String> {
    app_paths::browse_path_dialog(&app_type)
}

#[tauri::command]
async fn check_app_process_status(app_type: String) -> Result<bool, String> {
    run_blocking(move || app_paths::is_target_running(&app_type)).await
}

#[tauri::command]
async fn restart_target_app(
    app_type: String,
    custom_path: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        process_manager::restart_target_app(&app_type, custom_path.as_deref())
    })
    .await
    .map_err(|e| format!("进程任务执行异常: {}", e))?
}

#[tauri::command]
async fn execute_in_terminal(operation_id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || process_manager::execute_in_terminal(&operation_id))
        .await
        .map_err(|e| format!("终端启动异常: {}", e))?
}

// ==================== Agent Workspace Authorization Commands ====================

#[tauri::command]
fn list_agent_workspace_requests() -> Result<Vec<cursor::workspace_auth::WorkspaceRequest>, String>
{
    cursor::workspace_auth::list_requests()
}

#[tauri::command]
async fn list_agent_workspace_grants() -> Result<Vec<cursor::workspace_auth::WorkspaceGrant>, String>
{
    run_blocking(cursor::workspace_auth::list_grants).await?
}

#[tauri::command]
async fn grant_agent_workspace(path: String) -> Result<(), String> {
    run_blocking(move || cursor::workspace_auth::grant(&path)).await?
}

#[tauri::command]
fn deny_agent_workspace_request(path: String) -> Result<(), String> {
    cursor::workspace_auth::deny(&path)
}

#[tauri::command]
async fn revoke_agent_workspace(path: String) -> Result<(), String> {
    run_blocking(move || cursor::workspace_auth::revoke(&path)).await?
}

// ==================== End Agent Workspace Authorization Commands ====================

#[tauri::command]
async fn fetch_latest_installer_info(
    app_type: String,
) -> Result<installer_download::AppInstallerInfo, String> {
    installer_download::fetch_latest_installer_info(&app_type).await
}

#[tauri::command]
async fn download_installer_file(
    app_type: String,
    on_event: tauri::ipc::Channel<installer_download::AppDownloadEvent>,
) -> Result<String, String> {
    installer_download::download_installer_file(app_type, on_event).await
}

#[tauri::command]
async fn run_installer_file(record_id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || installer_download::run_installer_file(record_id))
        .await
        .map_err(|e| format!("执行安装程序异常: {}", e))?
}

#[tauri::command]
async fn show_file_in_folder(file_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || installer_download::show_file_in_folder(file_path))
        .await
        .map_err(|e| format!("定位文件异常: {}", e))?
}

#[tauri::command]
async fn open_system_uri(uri_id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || installer_download::open_system_uri(uri_id))
        .await
        .map_err(|e| format!("调起系统协议异常: {}", e))?
}

#[tauri::command]
async fn get_codex_config() -> Result<codex::CodexConfig, error::AppError> {
    run_blocking(codex::get_codex_config)
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
fn set_codex_config(
    url: String,
    api_key: String,
    model: Option<String>,
) -> Result<(), error::AppError> {
    codex::set_codex_config(url, api_key, model)
}

#[tauri::command]
async fn reset_all_client_configs() -> Result<reset::ResetResult, String> {
    let reset_guard = reset::begin_reset().map_err(|error| error.to_string())?;
    // Stop local gateways before restoring files so no in-process cache can
    // immediately rewrite the just-restored configuration.
    let mut warnings = Vec::new();
    let accio_bridge_error = accio::stop_bridge_for_reset().await.err();
    let cursor_bridge_error = cursor::stop_bridge_for_reset().await.err();
    if let Some(error) = &accio_bridge_error {
        warnings.push(format!("Accio Bridge 停止失败: {error}"));
    }
    if let Some(error) = &cursor_bridge_error {
        warnings.push(format!("Cursor Bridge 停止失败: {error}"));
    }

    let restore_result = tokio::task::spawn_blocking(move || {
        let _reset_guard = reset_guard;
        let mut result =
            reset::with_reset(|| reset::restore_all(cursor_bridge_error, accio_bridge_error))?;
        result.warnings.extend(warnings);
        Ok::<_, error::AppError>(result)
    })
    .await
    .map_err(|error| format!("恢复任务执行异常: {error}"))?
    .map_err(|error| error.to_string())?;

    Ok(restore_result)
}

#[tauri::command]
async fn preview_client_reset() -> Result<reset::ResetPreview, String> {
    tokio::task::spawn_blocking(reset::preview_reset)
        .await
        .map_err(|error| format!("预览任务执行异常: {error}"))?
        .map_err(|error| error.to_string())
}

/// Reset one client back to its own (official) login. Other clients keep
/// their configuration, snapshots and running gateways. The reset gate is
/// global, so a write another client had in flight (for example a model-list
/// cache refresh) is rejected once and simply retried on its next refresh.
#[tauri::command]
async fn restore_client_to_official(client: String) -> Result<reset::ResetResult, String> {
    let client = reset::known_client(&client).map_err(|error| error.to_string())?;
    let reset_guard = reset::begin_reset().map_err(|error| error.to_string())?;
    // Only this client's gateway is stopped, before its files are touched, so
    // no in-process cache can rewrite the configuration just removed.
    let bridge_error = match client {
        "Accio Work" => accio::stop_bridge_for_reset().await.err(),
        "Cursor" => cursor::stop_bridge_for_reset().await.err(),
        _ => None,
    };
    let bridge_warning = bridge_error
        .as_ref()
        .map(|error| format!("{client} 本地连接服务停止失败: {error}"));

    tokio::task::spawn_blocking(move || {
        let _reset_guard = reset_guard;
        let mut result = reset::with_reset(|| reset::restore_client(client, bridge_error))?;
        result.warnings.extend(bridge_warning);
        result.warnings.extend(remaining_override_warning(client));
        Ok::<_, error::AppError>(result)
    })
    .await
    .map_err(|error| format!("恢复任务执行异常: {error}"))?
    .map_err(|error| error.to_string())
}

/// After a reset, an endpoint override that AI Helper does not own may still
/// be in effect (it was there before the first takeover). It is reported, not
/// removed: only the user can decide about settings AI Helper never wrote.
fn remaining_override_warning(client: &str) -> Option<String> {
    let base_url = match client {
        "Claude Code" => claude::get_claude_config().ok()?.base_url,
        "Codex / ChatGPT" => codex::get_codex_config().ok()?.base_url,
        _ => return None,
    };
    let base_url = base_url.trim();
    if base_url.is_empty() || reset::managed_url(base_url) {
        return None;
    }
    Some(format!(
        "{client} 仍在使用其他服务地址 {base_url}。它不是 AI Helper 写入的，已保留。"
    ))
}

#[tauri::command]
async fn preview_client_restore(client: String) -> Result<reset::ResetPreview, String> {
    tokio::task::spawn_blocking(move || reset::preview_client(&client))
        .await
        .map_err(|error| format!("预览任务执行异常: {error}"))?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_claude_config() -> Result<claude::ClaudeConfig, error::AppError> {
    run_blocking(claude::get_claude_config)
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
fn set_claude_config(
    url: String,
    api_key: String,
    model: Option<String>,
) -> Result<(), error::AppError> {
    claude::set_claude_config(url, api_key, model)
}

#[tauri::command]
async fn get_workbuddy_config() -> Result<workbuddy::WorkbuddyUIConfig, error::AppError> {
    run_blocking(workbuddy::get_workbuddy_config)
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
fn set_workbuddy_config(payload: workbuddy::WorkbuddySavePayload) -> Result<(), error::AppError> {
    workbuddy::set_workbuddy_config(payload)
}

#[tauri::command]
async fn get_dsh_config(
    profile: Option<String>,
) -> Result<deepseek_harness::DshUIConfig, error::AppError> {
    run_blocking(move || deepseek_harness::get_dsh_config(profile))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn set_dsh_config(
    payload: deepseek_harness::DshSavePayload,
) -> Result<deepseek_harness::DshSaveResult, error::AppError> {
    run_blocking(move || deepseek_harness::set_dsh_config(payload))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn fetch_dsh_models(url: Option<String>, api_key: String) -> Result<Vec<String>, String> {
    deepseek_harness::fetch_dsh_models(url, api_key).await
}

#[tauri::command]
fn classify_dsh_models(models: Vec<String>) -> Vec<deepseek_harness::DshModelRoute> {
    deepseek_harness::classify_dsh_models(models)
}

#[tauri::command]
async fn sync_workbuddy_models(
    payload: workbuddy::WorkbuddySavePayload,
    extra_models: Vec<String>,
) -> Result<workbuddy::WorkbuddySyncResult, error::AppError> {
    run_blocking(move || workbuddy::sync_workbuddy_models(payload, extra_models))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn list_skill_catalog() -> Result<skills::SkillCatalog, error::AppError> {
    run_blocking(skills::list_skill_catalog)
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn install_skill(
    id: String,
    clients: Vec<String>,
) -> Result<Vec<skills::SkillActionResult>, error::AppError> {
    run_blocking(move || skills::install_skill(&id, &clients))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn uninstall_skill(
    id: String,
    clients: Vec<String>,
) -> Result<Vec<skills::SkillActionResult>, error::AppError> {
    run_blocking(move || skills::uninstall_skill(&id, &clients))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn check_env_conflicts(
    client: String,
) -> Result<Vec<env_conflicts::EnvConflict>, error::AppError> {
    run_blocking(move || env_conflicts::check_env_conflicts(&client))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
async fn disable_env_conflicts(
    client: String,
    conflicts: Vec<env_conflicts::EnvConflict>,
) -> Result<usize, error::AppError> {
    run_blocking(move || env_conflicts::disable_env_conflicts(&client, conflicts))
        .await
        .map_err(error::AppError::Other)?
}

#[tauri::command]
fn delete_workbuddy_model(
    model_id: String,
) -> Result<Vec<workbuddy::WorkbuddyModelEntry>, error::AppError> {
    workbuddy::delete_workbuddy_model(model_id)
}

#[tauri::command]
async fn check_for_updates() -> Result<updater::UpdateInfo, String> {
    // Bob Work 还没有自己的发布渠道。继承来的更新源是 AI Helper 的安装包，
    // 绝不能装到 Bob Work 上，所以这里固定返回“没有更新”。
    Ok(updater::no_update_available())
}

#[tauri::command]
async fn download_and_install_update(
    app: tauri::AppHandle,
    version: String,
    on_event: tauri::ipc::Channel<updater::UpdateDownloadEvent>,
) -> Result<(), String> {
    let _ = (app, version, on_event);
    Err("Bob Work 暂未开放自动更新".to_string())
}

#[tauri::command]
async fn check_bob_api_network() -> network::NetworkStatus {
    network::check_bob_api_network().await
}

#[tauri::command]
async fn test_codex_config(url: String, api_key: String, model: String) -> api_test::ApiTestResult {
    api_test::test_codex_config(url, api_key, model).await
}

#[tauri::command]
async fn test_claude_config(
    url: String,
    api_key: String,
    model: String,
) -> api_test::ApiTestResult {
    api_test::test_claude_config(url, api_key, model).await
}

#[tauri::command]
async fn test_codex_stream(
    url: String,
    api_key: String,
    model: String,
    on_event: tauri::ipc::Channel<api_test::TestStreamEvent>,
) -> api_test::ApiTestResult {
    api_test::test_codex_stream(url, api_key, model, on_event).await
}

#[tauri::command]
async fn test_claude_stream(
    url: String,
    api_key: String,
    model: String,
    on_event: tauri::ipc::Channel<api_test::TestStreamEvent>,
) -> api_test::ApiTestResult {
    api_test::test_claude_stream(url, api_key, model, on_event).await
}

#[tauri::command]
async fn test_workbuddy_stream(
    url: String,
    api_key: String,
    model: String,
    on_event: tauri::ipc::Channel<api_test::TestStreamEvent>,
) -> api_test::ApiTestResult {
    api_test::test_workbuddy_stream(url, api_key, model, on_event).await
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct AccioBridgeStatus {
    pub is_running: bool,
    pub port: Option<u16>,
}

#[tauri::command]
async fn get_accio_config() -> Result<accio::AccioUIConfig, String> {
    run_blocking(|| {
        let running = accio::is_bridge_running();
        let port = accio::get_bridge_port();
        accio::get_accio_ui_config(running, port)
    })
    .await
}

#[tauri::command]
fn set_accio_config(config: serde_json::Value) -> Result<(), error::AppError> {
    let existing = accio::load_accio_config();
    let mut config = accio::config::merge_config_update(config, &existing)?;
    let old_fp = accio::model_source_fingerprint(&existing.base_url, &existing.api_key);
    let new_fp = accio::model_source_fingerprint(&config.base_url, &config.api_key);

    if config.cached_models.is_empty() {
        if old_fp == new_fp && !existing.cached_models.is_empty() {
            // 前端更新配置通常省略了 cached_models，凭据未变时保留现存缓存
            config.cached_models = existing.cached_models;
            config.cached_models_fingerprint = new_fp;
        } else {
            // 凭据已改变，失效并清空缓存
            config.cached_models_fingerprint.clear();
            accio::invalidate_model_list_cache();
        }
    } else {
        config.cached_models_fingerprint = new_fp;
        accio::invalidate_model_list_cache();
    }

    accio::save_accio_config(&config)?;
    if accio::is_bridge_running() {
        tauri::async_runtime::spawn(async {
            accio::refresh_model_list_cache().await;
        });
    }
    Ok(())
}

#[tauri::command]
async fn start_accio_bridge(port: Option<u16>) -> Result<u16, String> {
    accio::start_bridge(port, None).await
}

#[tauri::command]
async fn stop_accio_bridge() -> Result<(), String> {
    accio::stop_bridge().await
}

#[tauri::command]
fn get_accio_bridge_status() -> AccioBridgeStatus {
    AccioBridgeStatus {
        is_running: accio::is_bridge_running(),
        port: accio::get_bridge_port(),
    }
}

#[tauri::command]
async fn test_accio_stream(
    url: String,
    api_key: String,
    model: String,
    on_event: tauri::ipc::Channel<api_test::TestStreamEvent>,
) -> api_test::ApiTestResult {
    api_test::test_accio_stream(url, api_key, model, on_event).await
}

#[tauri::command]
async fn test_cursor_stream(
    url: String,
    api_key: String,
    model: String,
    on_event: tauri::ipc::Channel<api_test::TestStreamEvent>,
) -> api_test::ApiTestResult {
    api_test::test_cursor_stream(url, api_key, model, on_event).await
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct CursorBridgeStatus {
    pub is_running: bool,
    pub port: Option<u16>,
}

#[tauri::command]
async fn get_cursor_config() -> Result<cursor::CursorUIConfig, String> {
    run_blocking(|| {
        let running = cursor::is_bridge_running();
        let port = cursor::get_bridge_port();
        cursor::get_cursor_ui_config(running, port)
    })
    .await
}

#[tauri::command]
fn set_cursor_config(config: serde_json::Value) -> Result<(), error::AppError> {
    let existing = cursor::load_cursor_config();
    let config = cursor::config::merge_config_update(config, &existing)?;
    let old_fp = cursor::model_source_fingerprint(&existing.base_url, &existing.api_key);
    let new_fp = cursor::model_source_fingerprint(&config.base_url, &config.api_key);
    let source_changed = old_fp != new_fp;

    // Persist before scheduling a refresh so the background task always reads
    // the new endpoint and key rather than racing against this write.
    cursor::save_cursor_config(&config)?;

    if source_changed {
        cursor::invalidate_model_list_cache();
        // Tauri executes synchronous commands on a blocking thread where there
        // may be no entered Tokio runtime. Its global runtime is safe here.
        tauri::async_runtime::spawn(async {
            cursor::refresh_model_list_cache().await;
        });
    }

    Ok(())
}

#[tauri::command]
async fn start_cursor_bridge(port: Option<u16>) -> Result<u16, String> {
    cursor::start_bridge(port, None).await
}

#[tauri::command]
async fn stop_cursor_bridge() -> Result<(), String> {
    cursor::stop_bridge().await
}

#[tauri::command]
fn get_cursor_bridge_status() -> CursorBridgeStatus {
    CursorBridgeStatus {
        is_running: cursor::is_bridge_running(),
        port: cursor::get_bridge_port(),
    }
}

#[tauri::command]
async fn get_cursor_patch_status(
    custom_path: Option<String>,
) -> Result<cursor::CursorPatchInfo, String> {
    run_blocking(move || cursor::get_patch_status(custom_path.as_deref())).await
}

#[tauri::command]
async fn patch_cursor_client(
    custom_path: Option<String>,
    bridge_port: Option<u16>,
) -> Result<String, String> {
    run_blocking(move || {
        reset::with_config_write(|| {
            let port = bridge_port
                .or_else(cursor::get_bridge_port)
                .unwrap_or_else(|| cursor::load_cursor_config().bridge_port);
            cursor::apply_patch(custom_path.as_deref(), port).map_err(error::AppError::Other)
        })
        .map_err(|error| error.to_string())
    })
    .await?
}

#[tauri::command]
async fn restore_cursor_client(custom_path: Option<String>) -> Result<String, String> {
    run_blocking(move || {
        reset::with_config_write(|| {
            cursor::restore_patch(custom_path.as_deref()).map_err(error::AppError::Other)
        })
        .map_err(|error| error.to_string())
    })
    .await?
}

#[tauri::command]
async fn fetch_codex_models(
    url: String,
    api_key: String,
) -> Result<Vec<model_fetch::FetchedModel>, String> {
    model_fetch::fetch_models(&url, &api_key).await
}

#[tauri::command]
async fn fetch_claude_models(
    url: String,
    api_key: String,
) -> Result<Vec<model_fetch::FetchedModel>, String> {
    model_fetch::fetch_models(&url, &api_key).await
}

#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Only http and https URLs are allowed".to_string());
    }
    tokio::task::spawn_blocking(move || opener::open(&trimmed).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_config_file(path: String) -> Result<(), String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("配置文件路径为空".to_string());
    }

    let expanded_path = if trimmed.starts_with("~/") || trimmed.starts_with("~\\") {
        if let Some(home) = dirs::home_dir() {
            home.join(&trimmed[2..])
        } else {
            std::path::PathBuf::from(&trimmed)
        }
    } else if trimmed == "~" {
        dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from(&trimmed))
    } else {
        std::path::PathBuf::from(&trimmed)
    };

    if !expanded_path.exists() {
        return Err(format!("配置文件不存在: {}", expanded_path.display()));
    }

    tokio::task::spawn_blocking(move || match opener::open(&expanded_path) {
        Ok(()) => Ok(()),
        Err(open_err) => {
            log::warn!(
                "opener::open 失败 ({:?})，尝试系统后备方案打开: {}",
                open_err,
                expanded_path.display()
            );

            #[cfg(target_os = "windows")]
            {
                if std::process::Command::new("notepad.exe")
                    .arg(&expanded_path)
                    .spawn()
                    .is_ok()
                {
                    return Ok(());
                }
                if std::process::Command::new("explorer.exe")
                    .arg(format!("/select,{}", expanded_path.display()))
                    .spawn()
                    .is_ok()
                {
                    return Ok(());
                }
            }

            #[cfg(target_os = "macos")]
            {
                if std::process::Command::new("open")
                    .arg("-t")
                    .arg(&expanded_path)
                    .spawn()
                    .is_ok()
                {
                    return Ok(());
                }
            }

            #[cfg(target_os = "linux")]
            {
                if std::process::Command::new("xdg-open")
                    .arg(&expanded_path)
                    .spawn()
                    .is_ok()
                {
                    return Ok(());
                }
            }

            Err(format!("无法打开配置文件: {}", open_err))
        }
    })
    .await
    .map_err(|e| format!("打开配置文件任务执行异常: {}", e))?
}

#[tauri::command]
async fn get_site_status() -> Result<auth::SiteStatus, String> {
    auth::get_site_status().await
}

#[tauri::command]
async fn get_encryption_key() -> Result<auth::EncryptionKeyData, String> {
    auth::get_encryption_key().await
}

#[tauri::command]
async fn generate_captcha() -> Result<auth::CaptchaGenerateData, String> {
    auth::generate_captcha().await
}

#[tauri::command]
async fn verify_captcha(captcha_id: String, x: i32, y: i32) -> Result<(), String> {
    auth::verify_captcha(captcha_id, x, y).await
}

#[tauri::command]
async fn login_account(payload: auth::LoginPayload) -> Result<auth::LoginResult, String> {
    auth::login(payload).await
}

#[tauri::command]
async fn login_2fa(flow_token: String, code: String) -> Result<auth::LoginSuccessData, String> {
    auth::login_2fa(flow_token, code).await
}

#[tauri::command]
async fn get_auth_state() -> auth::CurrentAuthState {
    auth::get_auth_state().await
}

#[tauri::command]
async fn refresh_auth_session() -> Result<auth::LoginSuccessData, String> {
    auth::refresh_session().await
}

#[tauri::command]
async fn logout_account() -> Result<(), String> {
    auth::logout().await
}

#[tauri::command]
async fn get_user_tokens(
    all: Option<bool>,
    force: Option<bool>,
) -> Result<Vec<auth::TokenItem>, String> {
    auth::get_user_tokens(all, force.unwrap_or(false)).await
}

#[tauri::command]
async fn get_token_key(token_id: i64) -> Result<String, String> {
    auth::get_token_key(token_id).await
}

#[tauri::command]
async fn update_user_token_group(
    token_id: i64,
    new_group: String,
) -> Result<auth::TokenItem, String> {
    auth::update_user_token_group(token_id, new_group).await
}

#[tauri::command]
async fn create_user_token(name: String, group: String) -> Result<auth::TokenItem, String> {
    auth::create_user_token(name, group).await
}

#[tauri::command]
async fn ensure_user_token(
    name: String,
    group: String,
    preferred_token_id: Option<i64>,
) -> Result<auth::TokenItem, String> {
    auth::ensure_user_token(name, group, preferred_token_id).await
}

#[tauri::command]
async fn set_selected_token(
    token_id: Option<i64>,
    token_name: Option<String>,
) -> Result<(), String> {
    auth::set_selected_token(token_id, token_name).await
}

#[tauri::command]
async fn apply_api_key_to_agents(
    api_key: String,
    targets: Vec<String>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    auth::apply_api_key_to_agents(api_key, targets).await
}

#[tauri::command]
async fn get_channel_group_overview(
    hours: Option<u32>,
) -> Result<Vec<auth::ChannelGroupOverview>, String> {
    auth::get_channel_group_overview(hours).await
}

#[tauri::command]
async fn get_user_wallet(app: tauri::AppHandle) -> Result<auth::UserWalletInfo, String> {
    let wallet = auth::get_user_wallet().await?;
    tray::record_wallet(&app, &wallet);
    Ok(wallet)
}

/// 首页把各软件的状态报给托盘；登录状态变化时也调用它，让托盘重新读一次余额
#[tauri::command]
async fn update_tray(app: tauri::AppHandle, clients: Option<Vec<tray::TrayClient>>) {
    if let Some(clients) = clients {
        tray::set_clients(&app, clients);
    }
    tray::refresh_balance(&app).await;
}

#[tauri::command]
async fn delete_user_token(token_id: i64) -> Result<(), String> {
    auth::delete_user_token(token_id).await
}

#[tauri::command]
async fn update_user_token_status(token_id: i64, status: i32) -> Result<(), String> {
    auth::update_user_token_status(token_id, status).await
}

#[tauri::command]
async fn get_token_auto_groups() -> Result<Vec<String>, String> {
    auth::get_token_auto_groups().await
}

#[tauri::command]
async fn get_user_available_groups() -> Result<Vec<String>, String> {
    auth::get_user_available_groups().await
}

#[tauri::command]
async fn get_user_usage_logs(
    params: auth::UsageLogQueryParams,
) -> Result<auth::UsageLogsResponse, String> {
    auth::get_user_usage_logs(params).await
}

#[tauri::command]
async fn get_user_usage_stat(
    params: auth::UsageLogQueryParams,
) -> Result<auth::UsageStatData, String> {
    auth::get_user_usage_stat(params).await
}

#[tauri::command]
async fn get_pricing_data() -> Result<auth::PricingResponse, String> {
    auth::get_pricing_data().await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(agent_runtime::AgentState::default())
        .plugin(tauri_plugin_log::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::default().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if let Ok(dir) = app.path().resource_dir() {
                agent_runtime::set_bundled_dir(dir.join("runtime"));
            }
            if let Err(e) = tray::setup(app) {
                log::warn!("初始化系统托盘失败: {}", e);
            }

            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                {
                    let _ = window.set_decorations(false);
                    let _ = window.set_shadow(true);
                }
                let _ = window.show();
                #[cfg(debug_assertions)]
                window.open_devtools();
            }

            // 清除旧版本写入 reset_state.json 的 Accio / Cursor 配置快照（含明文凭据）
            tauri::async_runtime::spawn_blocking(|| match reset::scrub_owned_snapshots() {
                Ok(true) => log::info!("已从恢复基线中移除 AI Helper 自有配置的旧快照"),
                Ok(false) => {}
                Err(e) => log::warn!("清理恢复基线中的旧快照失败: {}", e),
            });

            // 启动时自动恢复 Bridge (若开启了 auto_start_bridge 且配置了 API Key)。
            // 读取配置时记录 generation，避免在此期间完成的一键重置被过期任务覆盖。
            let startup_generation = reset::current_generation();
            let accio_cfg = accio::config::load_accio_config();
            if accio_cfg.auto_start_bridge && !accio_cfg.api_key.trim().is_empty() {
                log::info!("正在自动拉起 Accio Work Bridge 网关...");
                tauri::async_runtime::spawn(async move {
                    if let Err(e) =
                        accio::start_bridge(Some(accio_cfg.bridge_port), Some(startup_generation))
                            .await
                    {
                        log::error!("自启动 Accio Bridge 异常: {}", e);
                    }
                });
            }

            let cursor_cfg = cursor::config::load_cursor_config();
            if cursor_cfg.auto_start_bridge && !cursor_cfg.api_key.trim().is_empty() {
                log::info!("正在自动拉起 Cursor Bridge 网关...");
                tauri::async_runtime::spawn(async move {
                    if let Err(e) =
                        cursor::start_bridge(Some(cursor_cfg.bridge_port), Some(startup_generation))
                            .await
                    {
                        log::error!("自启动 Cursor Bridge 异常: {}", e);
                    }
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_credential_status,
            confirm_credential_destination,
            get_codex_config,
            set_codex_config,
            reset_all_client_configs,
            preview_client_reset,
            restore_client_to_official,
            preview_client_restore,
            get_claude_config,
            set_claude_config,
            get_workbuddy_config,
            set_workbuddy_config,
            get_dsh_config,
            set_dsh_config,
            fetch_dsh_models,
            classify_dsh_models,
            delete_workbuddy_model,
            sync_workbuddy_models,
            check_env_conflicts,
            disable_env_conflicts,
            list_skill_catalog,
            install_skill,
            uninstall_skill,
            check_for_updates,
            download_and_install_update,
            check_bob_api_network,
            test_codex_config,
            test_claude_config,
            test_codex_stream,
            test_claude_stream,
            test_workbuddy_stream,
            get_accio_config,
            set_accio_config,
            start_accio_bridge,
            stop_accio_bridge,
            get_accio_bridge_status,
            test_accio_stream,
            get_cursor_config,
            set_cursor_config,
            start_cursor_bridge,
            stop_cursor_bridge,
            get_cursor_bridge_status,
            test_cursor_stream,
            get_cursor_patch_status,
            patch_cursor_client,
            restore_cursor_client,
            fetch_codex_models,
            fetch_claude_models,
            open_url,
            open_config_file,
            get_app_paths,
            save_app_paths,
            detect_app_path,
            detect_all_app_paths,
            browse_app_path,
            check_app_process_status,
            restart_target_app,
            execute_in_terminal,
            fetch_latest_installer_info,
            download_installer_file,
            run_installer_file,
            show_file_in_folder,
            open_system_uri,
            get_site_status,
            get_encryption_key,
            generate_captcha,
            verify_captcha,
            login_account,
            login_2fa,
            get_auth_state,
            refresh_auth_session,
            logout_account,
            get_user_tokens,
            get_token_key,
            update_user_token_group,
            create_user_token,
            ensure_user_token,
            delete_user_token,
            update_user_token_status,
            get_token_auto_groups,
            get_user_available_groups,
            get_user_usage_logs,
            get_user_usage_stat,
            get_pricing_data,
            set_selected_token,
            apply_api_key_to_agents,
            get_channel_group_overview,
            get_user_wallet,
            update_tray,
            get_auto_start_status,
            set_auto_start_status,
            exit_app,
            feedback::get_system_diagnostic_info,
            feedback::submit_feishu_feedback,
            // Workspace Authorization
            list_agent_workspace_requests,
            list_agent_workspace_grants,
            grant_agent_workspace,
            deny_agent_workspace_request,
            revoke_agent_workspace,
            agent_runtime::agent_runtime_status,
            agent_runtime::agent_set_runtime_location,
            agent_runtime::agent_start,
            agent_runtime::agent_stop,
            agent_runtime::agent_prompt,
            agent_runtime::agent_resume,
            agent_runtime::agent_cancel,
            agent_runtime::agent_reply,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ai-helper")
        .run(|_app_handle, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                if let Some(window) = _app_handle.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });
}
