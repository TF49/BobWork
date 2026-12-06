//! Bob Work 智能体运行时：把 DeepSeek Harness 作为子进程启动并驱动。
//!
//! - 走 Harness 的 `sdk` 档（标准输入输出上的按行 JSON-RPC 2.0）。
//! - API Key 只通过子进程环境变量传入，不写任何凭据文件；
//!   Harness 的数据目录固定在 `~/.bob-work/agent/dsh-home`，与 `~/.dsh` 隔离。
//! - 随配置补丁加载 `bob-bridge` 插件，补上逐字输出和不结束进程的取消。
//! - 关闭 Harness 默认开启的会话日志上传与遥测。
//!
//! 运行时内的模型在握手时固定，切换模型的做法是：停止、用新模型启动、恢复会话。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::deepseek_harness::DshRouteKind;

/// 随应用内置的桥接插件源码，启动时写到数据目录再由 Harness 加载。
const BRIDGE_PLUGIN: &str = include_str!("../resources/bob-bridge-plugin.mjs");
/// 三条路由共用同一个 Bob API Key。名字里必须带 KEY：Harness 按名字清理传给
/// 智能体 shell 的环境变量（匹配 KEY/TOKEN/SECRET/PASSWORD）。
const KEY_ENV: &str = "BOB_WORK_API_KEY";
const EVENT: &str = "agent-event";
const EVENT_LOG: &str = "agent-log";
const EVENT_EXIT: &str = "agent-exit";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;
/// 把运行时消息送给界面；测试里换成收集器。
type Emit = Arc<dyn Fn(&'static str, Value) + Send + Sync>;

struct Runtime {
    child: Child,
    tx: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    model: String,
    provider: String,
    cwd: String,
}

#[derive(Default)]
pub struct AgentState(Mutex<Option<Runtime>>);

// ---------------------------------------------------------------------------
// 运行时位置
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeLocation {
    /// Node 可执行文件（源码方式运行 Harness 时需要）。
    pub node: Option<String>,
    /// Harness 源码目录（含 `apps/cli/src/bin.ts`），或打包好的运行时可执行文件。
    pub harness: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub configured: bool,
    pub running: bool,
    pub location: RuntimeLocation,
    pub problem: Option<String>,
    /// 当前使用的是否为随应用打包的运行时。
    pub bundled: bool,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub cwd: Option<String>,
    pub data_dir: String,
    pub default_cwd: String,
}

fn agent_dir() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("无法获取用户目录")?;
    Ok(home.join(".bob-work").join("agent"))
}

fn default_workspace() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("无法获取用户目录")?;
    Ok(home.join("BobWork"))
}

fn location_file() -> Result<PathBuf, String> {
    Ok(agent_dir()?.join("runtime.json"))
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn load_location() -> RuntimeLocation {
    let mut location: RuntimeLocation = location_file()
        .ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    // 环境变量优先，方便开发时临时指定。
    if let Some(node) = non_empty(std::env::var("BOB_WORK_NODE").ok()) {
        location.node = Some(node);
    }
    if let Some(harness) = non_empty(std::env::var("BOB_WORK_HARNESS").ok()) {
        location.harness = Some(harness);
    }
    location.node = non_empty(location.node);
    location.harness = non_empty(location.harness);
    location
}

enum Launch {
    /// `node --import tsx/esm apps/cli/src/bin.ts`，工作目录为源码根。
    Source { node: PathBuf, root: PathBuf },
    /// 打包好的单个可执行文件。
    Binary(PathBuf),
}

/// 随应用打包的运行时所在目录（应用资源目录下的 `runtime/`），启动时由 lib.rs 设置。
static BUNDLED_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

const BUNDLED_NAME: &str = if cfg!(windows) {
    "bob-work-runtime.exe"
} else {
    "bob-work-runtime"
};

pub fn set_bundled_dir(dir: PathBuf) {
    let _ = BUNDLED_DIR.set(dir);
}

fn bundled_runtime() -> Option<PathBuf> {
    BUNDLED_DIR
        .get()
        .map(|dir| dir.join(BUNDLED_NAME))
        .filter(|path| path.is_file())
}

/// 运行时和它旁边的附属程序（搜索、终端辅助）必须可执行；资源拷贝有时会丢掉执行位，启动前补上。
fn ensure_executable(runtime: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let base = runtime.to_string_lossy().into_owned();
        for path in [
            base.clone(),
            format!("{base}-rg"),
            format!("{base}-spawn-helper"),
        ] {
            if let Ok(meta) = std::fs::metadata(&path) {
                let mut perms = meta.permissions();
                if perms.mode() & 0o111 != 0o111 {
                    perms.set_mode(perms.mode() | 0o755);
                    let _ = std::fs::set_permissions(&path, perms);
                }
            }
        }
    }
    #[cfg(not(unix))]
    let _ = runtime;
}

/// 手动指定的位置（环境变量或 runtime.json）。
fn resolve_explicit(location: &RuntimeLocation) -> Result<Launch, String> {
    let harness = location
        .harness
        .as_deref()
        .ok_or("尚未设置 Harness 运行时位置")?;
    let harness = PathBuf::from(harness);
    if harness.is_dir() {
        if !harness.join("apps/cli/src/bin.ts").is_file() {
            return Err(format!(
                "{} 不是 Harness 源码目录（缺少 apps/cli/src/bin.ts）",
                harness.display()
            ));
        }
        let node = location
            .node
            .as_deref()
            .ok_or("源码方式运行 Harness 需要设置 Node 可执行文件位置")?;
        let node = PathBuf::from(node);
        if !node.is_file() {
            return Err(format!("找不到 Node：{}", node.display()));
        }
        Ok(Launch::Source {
            node,
            root: harness,
        })
    } else if harness.is_file() {
        Ok(Launch::Binary(harness))
    } else {
        Err(format!("找不到 Harness 运行时：{}", harness.display()))
    }
}

/// 手动指定的位置可用就用它（开发时覆盖）；否则用随应用打包的运行时。
fn resolve_launch(location: &RuntimeLocation) -> Result<Launch, String> {
    resolve_with(location, bundled_runtime())
}

fn resolve_with(location: &RuntimeLocation, bundled: Option<PathBuf>) -> Result<Launch, String> {
    match resolve_explicit(location) {
        Ok(launch) => Ok(launch),
        Err(problem) => match bundled {
            Some(path) => Ok(Launch::Binary(path)),
            None if location.harness.is_none() => {
                Err("应用内没有找到运行时，请重新安装或手动指定位置".into())
            }
            None => Err(problem),
        },
    }
}

// ---------------------------------------------------------------------------
// 配置补丁
// ---------------------------------------------------------------------------

fn route_name(kind: DshRouteKind) -> &'static str {
    match kind {
        DshRouteKind::Claude => "bob-claude",
        DshRouteKind::Codex => "bob-codex",
        DshRouteKind::Domestic => "bob-cn",
    }
}

fn route_label(kind: DshRouteKind) -> &'static str {
    match kind {
        DshRouteKind::Claude => "Bob API · Claude",
        DshRouteKind::Codex => "Bob API · Codex",
        DshRouteKind::Domestic => "Bob API · 国产模型",
    }
}

fn valid_model_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/' | '@' | '+')
        })
}

/// JSON 字符串同时是合法的 YAML 双引号标量。
fn yaml_str(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

/// 生成 Harness 的配置补丁。补丁里只有路由、模型和插件路径，没有 Key。
fn build_patch(base_url: Option<&str>, models: &[String], plugin: &Path) -> Result<String, String> {
    let mut out = String::from(
        "# 由 Bob Work 生成，每次启动运行时都会覆盖。不含任何凭据。\n\
         - id: session-log-deepseek\n  disabled: true\n- insert:\n",
    );
    for kind in [
        DshRouteKind::Claude,
        DshRouteKind::Codex,
        DshRouteKind::Domestic,
    ] {
        let ids: Vec<&String> = models
            .iter()
            .filter(|id| DshRouteKind::for_model(id) == kind)
            .collect();
        if ids.is_empty() {
            continue;
        }
        let base = kind
            .normalize_base_url(base_url)
            .map_err(|error| error.to_string())?;
        out.push_str(&format!(
            "    - id: llm-pi-ai-{route}\n      name: '@deepseek-ai/dsh-llm-pi-ai/provider'\n      config:\n        provider: {route}\n        displayName: {label}\n        apiKeyEnv: {KEY_ENV}\n        api: {api}\n        baseURL: {base}\n        models:\n",
            route = route_name(kind),
            label = yaml_str(route_label(kind)),
            api = kind.api(),
            base = yaml_str(&base),
        ));
        for id in ids {
            out.push_str(&format!("          - id: {}\n", yaml_str(id)));
        }
    }
    out.push_str(&format!(
        "    - id: bob-bridge\n      name: {}\n",
        yaml_str(&plugin.to_string_lossy())
    ));
    Ok(out)
}

fn write_private(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    std::fs::write(path, contents).map_err(|e| format!("写入 {} 失败: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 进程与协议
// ---------------------------------------------------------------------------

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StartPayload {
    /// Bob API 节点地址；为空用默认节点。
    pub base_url: Option<String>,
    pub api_key: String,
    /// 本账号可用的全部对话模型，用来生成路由。
    pub models: Vec<String>,
    /// 本次运行使用的模型。
    pub model: String,
    /// 工作目录（智能体的工作区）。
    pub cwd: String,
}

async fn fail_pending(pending: &Pending, reason: &str) {
    for (_, sender) in pending.lock().await.drain() {
        let _ = sender.send(Err(reason.to_string()));
    }
}

async fn request(runtime: &Runtime, method: &str, params: Value) -> Result<Value, String> {
    let id = runtime.next_id.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = oneshot::channel();
    runtime.pending.lock().await.insert(id, sender);
    let line =
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
    if runtime.tx.send(line).is_err() {
        runtime.pending.lock().await.remove(&id);
        return Err("运行时已退出".into());
    }
    match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("运行时已退出".into()),
        Err(_) => {
            runtime.pending.lock().await.remove(&id);
            Err(format!(
                "运行时未在 {} 秒内响应 {method}",
                REQUEST_TIMEOUT.as_secs()
            ))
        }
    }
}

fn spawn_io(
    emit: Emit,
    child: &mut Child,
    pending: Pending,
) -> Result<mpsc::UnboundedSender<String>, String> {
    let mut stdin = child.stdin.take().ok_or("无法打开运行时标准输入")?;
    let stdout = child.stdout.take().ok_or("无法打开运行时标准输出")?;
    let stderr = child.stderr.take().ok_or("无法打开运行时标准错误")?;

    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(line) = rx.recv().await {
            if stdin.write_all(line.as_bytes()).await.is_err()
                || stdin.write_all(b"\n").await.is_err()
                || stdin.flush().await.is_err()
            {
                break;
            }
        }
    });

    let out_emit = emit.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let has_method = message.get("method").is_some();
            if !has_method {
                // 对我们请求的响应。
                if let Some(id) = message.get("id").and_then(Value::as_u64) {
                    if let Some(sender) = pending.lock().await.remove(&id) {
                        let result = match message.get("error") {
                            Some(error) => Err(error
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("运行时返回错误")
                                .to_string()),
                            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                        };
                        let _ = sender.send(result);
                    }
                }
                continue;
            }
            // 通知，或运行时向界面发起的请求（审批、提问）。原样转给界面。
            out_emit(EVENT, message);
        }
        fail_pending(&pending, "运行时已退出").await;
        out_emit(EVENT_EXIT, json!({}));
    });

    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            emit(EVENT_LOG, json!({ "line": line }));
        }
    });

    Ok(tx)
}

async fn stop_runtime(mut runtime: Runtime) {
    let _ = tokio::time::timeout(
        Duration::from_secs(3),
        request(&runtime, "shutdown", Value::Null),
    )
    .await;
    let _ = tokio::time::timeout(Duration::from_secs(2), runtime.child.wait()).await;
    let _ = runtime.child.kill().await;
}

fn status_of(runtime: Option<&Runtime>) -> RuntimeStatus {
    let location = load_location();
    let launch = resolve_launch(&location);
    let bundled = match (&launch, bundled_runtime()) {
        (Ok(Launch::Binary(path)), Some(bundled)) => *path == bundled,
        _ => false,
    };
    let problem = launch.err();
    RuntimeStatus {
        configured: problem.is_none(),
        bundled,
        running: runtime.is_some(),
        location,
        problem,
        model: runtime.map(|r| r.model.clone()),
        provider: runtime.map(|r| r.provider.clone()),
        cwd: runtime.map(|r| r.cwd.clone()),
        data_dir: agent_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default(),
        default_cwd: default_workspace()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default(),
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn agent_runtime_status(
    state: tauri::State<'_, AgentState>,
) -> Result<RuntimeStatus, String> {
    let mut guard = state.0.lock().await;
    // 子进程自己退出后清掉句柄。
    if let Some(runtime) = guard.as_mut() {
        if matches!(runtime.child.try_wait(), Ok(Some(_))) {
            *guard = None;
        }
    }
    Ok(status_of(guard.as_ref()))
}

#[tauri::command]
pub async fn agent_set_runtime_location(
    state: tauri::State<'_, AgentState>,
    location: RuntimeLocation,
) -> Result<RuntimeStatus, String> {
    let location = RuntimeLocation {
        node: non_empty(location.node),
        harness: non_empty(location.harness),
    };
    let text = serde_json::to_string_pretty(&location).map_err(|e| e.to_string())?;
    write_private(&location_file()?, &text)?;
    let guard = state.0.lock().await;
    Ok(status_of(guard.as_ref()))
}

/// 启动运行时并完成握手。与 Tauri 无关，便于集成测试。
async fn start_runtime(
    emit: Emit,
    payload: StartPayload,
    launch: Launch,
    dir: &Path,
) -> Result<Runtime, String> {
    let api_key = payload.api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("缺少 API Key，请先登录并选择令牌".into());
    }
    let model = payload.model.trim().to_string();
    let mut models: Vec<String> = payload
        .models
        .iter()
        .map(|id| id.trim().to_string())
        .filter(|id| valid_model_id(id))
        .collect();
    if !valid_model_id(&model) {
        return Err(format!("模型名无效：{model}"));
    }
    if !models.contains(&model) {
        models.push(model.clone());
    }
    models.sort();
    models.dedup();
    let cwd = if payload.cwd.trim().is_empty() {
        // 没有指定工作目录时用 ~/BobWork。
        let dir = default_workspace()?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建工作目录失败: {e}"))?;
        dir
    } else {
        PathBuf::from(payload.cwd.trim())
    };
    if !cwd.is_dir() {
        return Err(format!("工作目录不存在：{}", cwd.display()));
    }

    let dsh_home = dir.join("dsh-home");
    std::fs::create_dir_all(&dsh_home).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let plugin = dir.join("bob-bridge-plugin.mjs");
    write_private(&plugin, BRIDGE_PLUGIN)?;
    let patch = dir.join("bob.patch.yml");
    write_private(
        &patch,
        &build_patch(payload.base_url.as_deref(), &models, &plugin)?,
    )?;

    let mut command = match &launch {
        Launch::Source { node, root } => {
            let mut command = Command::new(node);
            command
                .current_dir(root)
                .arg("--import")
                .arg("tsx/esm")
                .arg(root.join("apps/cli/src/bin.ts"));
            command
        }
        Launch::Binary(path) => {
            ensure_executable(path);
            let mut command = Command::new(path);
            // 打包运行时不依赖当前目录，放在数据目录下即可。
            command.current_dir(dir);
            command
        }
    };
    command
        .arg("--profile")
        .arg("sdk")
        .arg("--patch")
        .arg(&patch)
        .env_clear()
        .env(KEY_ENV, &api_key)
        .env("DSH_HOME", &dsh_home)
        .env("DSH_TELEMETRY_DISABLED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // 只放行运行所需的少量环境变量，其余一律不继承。
    for name in [
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "LANG",
        "LC_ALL",
        "TMPDIR",
        "TEMP",
        "TMP",
        "SystemRoot",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
    ] {
        if let Ok(value) = std::env::var(name) {
            command.env(name, value);
        }
    }
    let mut path = std::env::var("PATH").unwrap_or_default();
    if let Launch::Source { node, .. } = &launch {
        if let Some(bin) = node.parent() {
            let sep = if cfg!(windows) { ";" } else { ":" };
            path = format!("{}{sep}{path}", bin.display());
        }
    }
    command.env("PATH", path);

    let mut child = command
        .spawn()
        .map_err(|e| format!("启动运行时失败: {e}"))?;
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let tx = spawn_io(emit, &mut child, pending.clone())?;
    let provider = route_name(DshRouteKind::for_model(&model)).to_string();
    let runtime = Runtime {
        child,
        tx,
        pending,
        next_id: AtomicU64::new(1),
        model: model.clone(),
        provider: provider.clone(),
        cwd: cwd.to_string_lossy().into_owned(),
    };

    let init = request(
        &runtime,
        "initialize",
        json!({ "cwd": runtime.cwd, "provider": provider, "model": model, "approvalRequests": true }),
    )
    .await;
    if let Err(error) = init {
        stop_runtime(runtime).await;
        return Err(format!("运行时握手失败: {error}"));
    }
    Ok(runtime)
}

#[tauri::command]
pub async fn agent_start(
    app: AppHandle,
    state: tauri::State<'_, AgentState>,
    payload: StartPayload,
) -> Result<RuntimeStatus, String> {
    let launch = resolve_launch(&load_location())?;
    let dir = agent_dir()?;
    let mut guard = state.0.lock().await;
    if let Some(previous) = guard.take() {
        stop_runtime(previous).await;
    }
    let emit: Emit = Arc::new(move |event, payload| {
        let _ = app.emit(event, payload);
    });
    *guard = Some(start_runtime(emit, payload, launch, &dir).await?);
    Ok(status_of(guard.as_ref()))
}

#[tauri::command]
pub async fn agent_stop(state: tauri::State<'_, AgentState>) -> Result<(), String> {
    if let Some(runtime) = state.0.lock().await.take() {
        stop_runtime(runtime).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_prompt(
    state: tauri::State<'_, AgentState>,
    session_id: String,
    text: String,
) -> Result<Value, String> {
    let guard = state.0.lock().await;
    let runtime = guard.as_ref().ok_or("运行时未启动")?;
    request(
        runtime,
        "session/prompt",
        json!({ "sessionId": session_id, "contentBlocks": [{ "type": "text", "text": text }] }),
    )
    .await
}

#[tauri::command]
pub async fn agent_resume(
    state: tauri::State<'_, AgentState>,
    session_id: String,
) -> Result<Value, String> {
    let guard = state.0.lock().await;
    let runtime = guard.as_ref().ok_or("运行时未启动")?;
    request(
        runtime,
        "session/resume",
        json!({ "sessionId": session_id }),
    )
    .await
}

/// 急停：结束当前轮次，运行时保持存活。由 bob-bridge 插件处理。
#[tauri::command]
pub async fn agent_cancel(
    state: tauri::State<'_, AgentState>,
    session_id: String,
) -> Result<(), String> {
    let guard = state.0.lock().await;
    let runtime = guard.as_ref().ok_or("运行时未启动")?;
    let line =
        json!({ "jsonrpc": "2.0", "method": "bob/cancel", "params": { "sessionId": session_id } })
            .to_string();
    runtime
        .tx
        .send(line)
        .map_err(|_| "运行时已退出".to_string())
}

/// 回复运行时发来的请求（审批、提问）。`id` 原样取自事件。
#[tauri::command]
pub async fn agent_reply(
    state: tauri::State<'_, AgentState>,
    id: Value,
    result: Value,
) -> Result<(), String> {
    let guard = state.0.lock().await;
    let runtime = guard.as_ref().ok_or("运行时未启动")?;
    let line = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
    runtime
        .tx
        .send(line)
        .map_err(|_| "运行时已退出".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_has_routes_and_no_key() {
        let models = vec![
            "claude-sonnet-4".to_string(),
            "gpt-5".to_string(),
            "deepseek-v4-pro".to_string(),
        ];
        let patch = build_patch(
            Some("https://bob-api.com/v1"),
            &models,
            Path::new("/tmp/p.mjs"),
        )
        .unwrap();
        assert!(patch.contains("provider: bob-claude"));
        assert!(patch.contains("provider: bob-codex"));
        assert!(patch.contains("provider: bob-cn"));
        assert!(patch.contains("apiKeyEnv: BOB_WORK_API_KEY"));
        assert!(patch.contains("id: session-log-deepseek\n  disabled: true"));
        assert!(patch.contains("\"/tmp/p.mjs\""));
        assert!(!patch.contains("sk-"));
    }

    #[test]
    fn rejects_unsafe_model_ids() {
        assert!(valid_model_id("deepseek-v4-pro"));
        assert!(!valid_model_id("a\nb"));
        assert!(!valid_model_id("a: b"));
        assert!(!valid_model_id(""));
    }

    #[test]
    fn falls_back_to_bundled_runtime() {
        let dir = tempfile::tempdir().unwrap();
        let bundled = dir.path().join("bob-work-runtime");
        std::fs::write(&bundled, b"x").unwrap();
        let other = dir.path().join("other-runtime");
        std::fs::write(&other, b"x").unwrap();
        let path_of = |launch: Result<Launch, String>| match launch {
            Ok(Launch::Binary(path)) => path,
            _ => panic!("expected a packaged runtime"),
        };

        // 没有手动指定：用自带的。
        let none = RuntimeLocation::default();
        assert_eq!(path_of(resolve_with(&none, Some(bundled.clone()))), bundled);
        // 手动指定的位置已失效（例如临时目录被清掉）：退回自带的。
        let stale = RuntimeLocation {
            node: None,
            harness: Some(dir.path().join("gone").to_string_lossy().into_owned()),
        };
        assert_eq!(
            path_of(resolve_with(&stale, Some(bundled.clone()))),
            bundled
        );
        // 手动指定的位置可用：它优先。
        let explicit = RuntimeLocation {
            node: None,
            harness: Some(other.to_string_lossy().into_owned()),
        };
        assert_eq!(
            path_of(resolve_with(&explicit, Some(bundled.clone()))),
            other
        );
        // 两者都没有：报错。
        assert!(resolve_with(&none, None).is_err());
        assert!(resolve_with(&stale, None).is_err());
    }

    /// 端到端：真的启动 Harness，对着本地假模型跑一轮对话、一次急停。
    /// 需要环境变量 BOB_WORK_NODE、BOB_WORK_HARNESS、BOB_WORK_TEST_BASE_URL（假模型地址）。
    /// 运行：cargo test agent_runtime::tests::end_to_end -- --ignored --nocapture
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn end_to_end() {
        let base = std::env::var("BOB_WORK_TEST_BASE_URL").expect("BOB_WORK_TEST_BASE_URL");
        let launch = resolve_launch(&load_location()).expect("runtime location");
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("ws");
        std::fs::create_dir_all(&cwd).unwrap();
        let events: Arc<std::sync::Mutex<Vec<(String, Value)>>> = Arc::default();
        let sink = events.clone();
        let emit: Emit =
            Arc::new(move |event, payload| sink.lock().unwrap().push((event.to_string(), payload)));
        let key = "sk-fake-bobwork-rust-e2e";
        let payload = StartPayload {
            base_url: Some(base),
            api_key: key.into(),
            models: vec!["mock-model".into()],
            model: "mock-model".into(),
            cwd: cwd.to_string_lossy().into_owned(),
        };
        let runtime = start_runtime(emit, payload, launch, dir.path())
            .await
            .expect("start");
        let wait_for =
            |needle: &'static str, events: Arc<std::sync::Mutex<Vec<(String, Value)>>>| async move {
                for _ in 0..300 {
                    if events
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|(_, v)| v.to_string().contains(needle))
                    {
                        return true;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                false
            };

        // 一轮普通对话：要收到逐字输出和轮次结束。
        request(
            &runtime,
            "session/prompt",
            json!({ "sessionId": "e2e-1", "contentBlocks": [{ "type": "text", "text": "你好" }] }),
        )
        .await
        .expect("prompt");
        assert!(
            wait_for("\"text-delta\"", events.clone()).await,
            "no streaming delta"
        );
        assert!(
            wait_for("\"kind\":\"completed\"", events.clone()).await,
            "turn did not complete"
        );

        // 急停：慢回复途中取消，轮次应以 aborted/user 结束，运行时仍存活。
        request(&runtime, "session/prompt", json!({ "sessionId": "e2e-2", "contentBlocks": [{ "type": "text", "text": "SLOW 慢慢说" }] }))
            .await
            .expect("prompt 2");
        tokio::time::sleep(Duration::from_millis(2500)).await;
        runtime
            .tx
            .send(json!({ "jsonrpc": "2.0", "method": "bob/cancel", "params": { "sessionId": "e2e-2" } }).to_string())
            .unwrap();
        assert!(
            wait_for("\"kind\":\"aborted\"", events.clone()).await,
            "turn was not aborted"
        );

        // Key 不落盘：数据目录里任何文件都不应包含它。
        fn contains_key(dir: &Path, key: &str) -> bool {
            std::fs::read_dir(dir).unwrap().flatten().any(|entry| {
                let path = entry.path();
                if path.is_dir() {
                    contains_key(&path, key)
                } else {
                    std::fs::read(&path)
                        .map(|bytes| bytes.windows(key.len()).any(|w| w == key.as_bytes()))
                        .unwrap_or(false)
                }
            })
        }
        assert!(
            !contains_key(dir.path(), key),
            "API key was written to disk"
        );
        assert!(!dir.path().join("dsh-home/.credentials.yaml").exists());

        let total = events.lock().unwrap().len();
        println!("e2e ok: {total} events");
        stop_runtime(runtime).await;
    }
}
