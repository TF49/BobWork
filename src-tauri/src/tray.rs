//! 系统托盘：余额一行、各软件的配置状态、常用操作，以及余额过低时的系统通知。
//!
//! 余额有两个来源：界面每次读钱包时顺手报过来（[`record_wallet`]），以及这里
//! 每隔一段时间自己读一次——窗口隐藏在托盘里时界面不一定在刷新，提醒不能靠它。
//! 软件状态由首页算好后通过 [`set_clients`] 推过来，这里只负责显示。

use serde::Deserialize;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

const TRAY_ID: &str = "main";
const TOPUP_URL: &str = "https://bob-api.com/console/topup";
/// 余额低于这个数（人民币）就提醒一次
pub const LOW_BALANCE_CNY: f64 = 5.0;
/// 提醒过之后，余额回到这个数以上才会再次提醒，避免在阈值附近来回触发
const REARM_BALANCE_CNY: f64 = LOW_BALANCE_CNY * 2.0;
const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10 * 60);
const MAX_CLIENT_ROWS: usize = 8;

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct TrayClient {
    pub name: String,
    /// 一句状态，例如「已配置」「差一步」
    pub status: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
enum Balance {
    /// 还没读到
    #[default]
    Unknown,
    LoggedOut,
    Cny(f64),
}

#[derive(Default)]
struct TrayState {
    balance: Balance,
    clients: Vec<TrayClient>,
    /// 已经为当前这次「余额过低」提醒过
    low_notified: bool,
}

static STATE: Mutex<TrayState> = Mutex::new(TrayState {
    balance: Balance::Unknown,
    clients: Vec::new(),
    low_notified: false,
});

fn is_low(balance: Balance) -> bool {
    matches!(balance, Balance::Cny(value) if value < LOW_BALANCE_CNY)
}

fn balance_label(balance: Balance) -> String {
    match balance {
        Balance::Unknown => "余额：读取中…".into(),
        Balance::LoggedOut => "还没有登录，点这里登录".into(),
        Balance::Cny(value) if value < LOW_BALANCE_CNY => {
            format!("余额不足：¥{value:.2}，点这里充值")
        }
        Balance::Cny(value) => format!("余额：¥{value:.2}"),
    }
}

fn tooltip(balance: Balance) -> String {
    match balance {
        Balance::Cny(value) if value < LOW_BALANCE_CNY => {
            format!("AI Helper - 余额不足 ¥{value:.2}")
        }
        Balance::Cny(value) => format!("AI Helper - 余额 ¥{value:.2}"),
        _ => "AI Helper".into(),
    }
}

/// 记下新的余额，返回这一次是否应该发提醒。
fn apply_balance(state: &mut TrayState, balance: Balance) -> bool {
    state.balance = balance;
    match balance {
        Balance::Cny(value) if value < LOW_BALANCE_CNY => {
            let notify = !state.low_notified;
            state.low_notified = true;
            notify
        }
        Balance::Cny(value) if value >= REARM_BALANCE_CNY => {
            state.low_notified = false;
            false
        }
        // 换了账号或退出登录后，下一个账号余额低时应当重新提醒
        Balance::LoggedOut => {
            state.low_notified = false;
            false
        }
        _ => false,
    }
}

fn client_label(client: &TrayClient) -> String {
    // 菜单一行放不下长句，状态里只取第一句
    let status = client
        .status
        .split(['。', '\n'])
        .next()
        .unwrap_or_default()
        .trim();
    let short: String = status.chars().take(24).collect();
    format!("{} · {}", client.name.trim(), short)
}

fn build_menu(app: &AppHandle, state: &TrayState) -> tauri::Result<Menu<Wry>> {
    let mut builder = MenuBuilder::new(app);
    let balance = MenuItemBuilder::with_id("balance", balance_label(state.balance)).build(app)?;
    builder = builder.item(&balance);
    if matches!(state.balance, Balance::Cny(_)) && !is_low(state.balance) {
        let topup = MenuItemBuilder::with_id("topup", "去充值").build(app)?;
        builder = builder.item(&topup);
    }
    if !state.clients.is_empty() {
        builder = builder.item(&PredefinedMenuItem::separator(app)?);
        for (index, client) in state.clients.iter().take(MAX_CLIENT_ROWS).enumerate() {
            let row = MenuItemBuilder::with_id(format!("client-{index}"), client_label(client))
                .build(app)?;
            builder = builder.item(&row);
        }
    }
    let show = MenuItemBuilder::with_id("show", "显示 AI Helper 窗口").build(app)?;
    let hide = MenuItemBuilder::with_id("hide", "隐藏主窗口").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "彻底退出 AI Helper").build(app)?;
    builder
        .item(&PredefinedMenuItem::separator(app)?)
        .items(&[&show, &hide])
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&quit)
        .build()
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn open_topup() {
    std::thread::spawn(|| {
        if let Err(error) = opener::open(TOPUP_URL) {
            log::warn!("打开充值页面失败: {error}");
        }
    });
}

fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        "balance" => {
            let balance = STATE.lock().map(|state| state.balance).unwrap_or_default();
            if is_low(balance) {
                open_topup();
            } else {
                show_window(app);
            }
        }
        "topup" => open_topup(),
        "show" => show_window(app),
        "hide" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        "quit" => app.exit(0),
        // 软件状态行：点了就回到主窗口处理
        other if other.starts_with("client-") => show_window(app),
        _ => {}
    }
}

pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle();
    let menu = {
        let state = STATE.lock().map_err(|_| "托盘状态不可用")?;
        build_menu(handle, &state)?
    };
    if let Some(icon) = app.default_window_icon().cloned() {
        TrayIconBuilder::with_id(TRAY_ID)
            .icon(icon)
            .menu(&menu)
            .show_menu_on_left_click(cfg!(not(target_os = "windows")))
            .tooltip("AI Helper")
            .on_menu_event(|app, event| handle_menu(app, event.id.as_ref()))
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    let app = tray.app_handle();
                    if let Some(window) = app.get_webview_window("main") {
                        if window.is_visible().unwrap_or(false) {
                            let _ = window.hide();
                        } else {
                            show_window(app);
                        }
                    }
                }
            })
            .build(app)?;
    }

    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            refresh_balance(&handle).await;
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    });
    Ok(())
}

/// 按当前状态重画菜单和悬停提示。菜单必须在主线程上改。
fn redraw(app: &AppHandle) {
    let handle = app.clone();
    let result = app.run_on_main_thread(move || {
        let Some(tray) = handle.tray_by_id(TRAY_ID) else {
            return;
        };
        let Ok(state) = STATE.lock() else {
            return;
        };
        match build_menu(&handle, &state) {
            Ok(menu) => {
                let _ = tray.set_menu(Some(menu));
            }
            Err(error) => log::warn!("更新托盘菜单失败: {error}"),
        }
        let _ = tray.set_tooltip(Some(tooltip(state.balance)));
        log::debug!(
            "托盘已更新：{}；{} 行软件状态",
            balance_label(state.balance),
            state.clients.len()
        );
    });
    if let Err(error) = result {
        log::warn!("更新托盘失败: {error}");
    }
}

fn notify_low_balance(app: &AppHandle, value: f64) {
    use tauri_plugin_notification::NotificationExt;
    let result = app
        .notification()
        .builder()
        .title("Bob API 余额不足")
        .body(format!(
            "余额还剩 ¥{value:.2}，用完后各个软件里的模型会停止响应。点托盘图标里的余额一行可以去充值。"
        ))
        .show();
    if let Err(error) = result {
        log::warn!("发送余额提醒失败: {error}");
    } else {
        log::info!("已发送余额不足提醒");
    }
}

fn update_balance(app: &AppHandle, balance: Balance) {
    let notify = {
        let Ok(mut state) = STATE.lock() else {
            return;
        };
        if state.balance == balance {
            return;
        }
        apply_balance(&mut state, balance)
    };
    redraw(app);
    if let (true, Balance::Cny(value)) = (notify, balance) {
        notify_low_balance(app, value);
    }
}

/// 界面读到钱包时调用
pub fn record_wallet(app: &AppHandle, wallet: &crate::auth::UserWalletInfo) {
    update_balance(app, Balance::Cny(wallet.quota_cny));
}

/// 自己读一次余额。读不到（断网等）时保留上一次的数，只有确认未登录才改成未登录。
pub async fn refresh_balance(app: &AppHandle) {
    if !crate::auth::get_auth_state().await.is_logged_in {
        update_balance(app, Balance::LoggedOut);
        return;
    }
    match crate::auth::get_user_wallet().await {
        Ok(wallet) => record_wallet(app, &wallet),
        Err(error) => log::debug!("托盘读取余额失败: {error}"),
    }
}

/// 首页算出各软件状态后推过来
pub fn set_clients(app: &AppHandle, clients: Vec<TrayClient>) {
    {
        let Ok(mut state) = STATE.lock() else {
            return;
        };
        if state.clients == clients {
            return;
        }
        state.clients = clients;
    }
    redraw(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn low_balance_notifies_once_until_it_recovers() {
        let mut state = TrayState::default();
        assert!(!apply_balance(&mut state, Balance::Cny(30.0)));
        assert!(apply_balance(&mut state, Balance::Cny(4.99)));
        // 继续下降不重复提醒
        assert!(!apply_balance(&mut state, Balance::Cny(1.0)));
        // 小额回升到阈值附近不算恢复
        assert!(!apply_balance(&mut state, Balance::Cny(6.0)));
        assert!(!apply_balance(&mut state, Balance::Cny(4.0)));
        // 充值后再次变低才会再提醒
        assert!(!apply_balance(&mut state, Balance::Cny(50.0)));
        assert!(apply_balance(&mut state, Balance::Cny(2.0)));
    }

    #[test]
    fn switching_account_rearms_the_alert() {
        let mut state = TrayState::default();
        assert!(apply_balance(&mut state, Balance::Cny(0.5)));
        assert!(!apply_balance(&mut state, Balance::LoggedOut));
        assert!(apply_balance(&mut state, Balance::Cny(0.5)));
    }

    #[test]
    fn labels_say_what_to_do() {
        assert_eq!(balance_label(Balance::Cny(12.345)), "余额：¥12.35");
        assert_eq!(
            balance_label(Balance::Cny(1.2)),
            "余额不足：¥1.20，点这里充值"
        );
        assert_eq!(balance_label(Balance::LoggedOut), "还没有登录，点这里登录");
        assert_eq!(tooltip(Balance::Unknown), "AI Helper");
        assert_eq!(
            client_label(&TrayClient {
                name: "Claude Code".into(),
                status: "已配置。重新打开后生效".into(),
            }),
            "Claude Code · 已配置"
        );
    }
}
