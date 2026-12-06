import { invoke as tauriInvoke, Channel } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { rememberTokenKeyFingerprint } from "./tokenKeyFingerprint";
import type {
  AgentWorkspaceGrant,
  AgentWorkspaceRequest,
  AgentConfig,
  ApiTestResult,
  AppPathsConfig,
  DetectedPathInfo,
  FetchedModel,
  NetworkStatus,
  TestStreamEvent,
  WorkbuddyUIConfig,
  WorkbuddySavePayload,
  WorkbuddyModelItem,
  DshModelRoute,
  DshSavePayload,
  DshSaveResult,
  DshUIConfig,
  AccioConfig,
  AccioBridgeStatus,
  CursorConfig,
  CursorBridgeStatus,
  CursorPatchInfo,
  SiteStatus,
  EncryptionKeyData,
  CaptchaGenerateData,
  LoginPayload,
  LoginSuccessData,
  LoginResult,
  TokenItem,
  CurrentAuthState,
  ChannelGroupOverview,
  UserWalletInfo,
  AppInstallerInfo,
  AppDownloadEvent,
  FeishuFeedbackPayload,
  FeedbackSubmitResult,
  UsageLogsResponse,
  UsageLogQueryParams,
  UsageStatData,
  PricingResponse,
  ResetResult,
  ResetPreview,
} from "../types";

export const isTauri =
  typeof window !== "undefined" &&
  Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

export interface CredentialStatus {
  source: "managed" | "external" | "unknown";
  authorized: boolean;
  can_confirm: boolean;
  origin: string;
  message: string | null;
}

export function getCredentialStatus(apiKey: string, destination: string): Promise<CredentialStatus> {
  return invoke<CredentialStatus>("get_credential_status", { apiKey, destination });
}

export function confirmCredentialDestination(apiKey: string, destination: string): Promise<CredentialStatus> {
  return invoke<CredentialStatus>("confirm_credential_destination", { apiKey, destination });
}

/**
 * 浏览器预览专用（不在桌面端生效）：在控制台写入
 * localStorage.ai_helper_preview_scenario = JSON，例如
 * {"loggedIn":true,"installed":["workbuddy","acciowork"],"configured":["workbuddy"],"running":["workbuddy"],"bridgeDown":true}
 * 即可不启动桌面端就检查首页卡片的各个状态。
 */
interface PreviewScenario {
  loggedIn?: boolean;
  installed?: string[];
  configured?: string[];
  running?: string[];
  bridgeDown?: boolean;
  /** 模拟连接测试失败（目前只作用于 WorkBuddy）；填数字时作为返回的 HTTP 状态码，如 402、401、404 */
  failTest?: boolean | number;
}

const PREVIEW_SCENARIO_KEY = "ai_helper_preview_scenario";
const PREVIEW_APP_TYPES = ["claude", "codex", "chatgpt", "workbuddy", "acciowork", "cursor", "dsh"];
const PREVIEW_RESET_CLIENTS: Record<string, string> = {
  WorkBuddy: "workbuddy",
  "Accio Work": "acciowork",
};

function readPreviewScenario(): PreviewScenario | null {
  try {
    const raw = localStorage.getItem(PREVIEW_SCENARIO_KEY);
    return raw ? (JSON.parse(raw) as PreviewScenario) : null;
  } catch {
    return null;
  }
}

function previewScenarioResponse(
  scenario: PreviewScenario,
  cmd: string,
  args?: Record<string, unknown>,
): { value: unknown } | null {
  const configured = (name: string) => Boolean(scenario.configured?.includes(name));
  switch (cmd) {
    case "get_auth_state":
      return scenario.loggedIn
        ? { value: { is_logged_in: true, user: { id: 1, username: "preview", display_name: "预览用户" } } }
        : null;
    case "detect_all_app_paths":
      return {
        value: PREVIEW_APP_TYPES.map((app_type) => ({
          app_type,
          path: scenario.installed?.includes(app_type) ? `/Applications/${app_type}.app` : "",
          exists: Boolean(scenario.installed?.includes(app_type)),
          source: "preview",
          is_running: Boolean(scenario.running?.includes(app_type)),
        })),
      };
    case "get_workbuddy_config":
      return configured("workbuddy")
        ? {
            value: {
              config_exists: true,
              config_path: "~/.workbuddy/models.json",
              base_url: "https://bob-api.com/v1",
              api_key: "preview-key",
              model: "glm-5.3",
              configured_models: [{ id: "glm-5.3", name: "glm-5.3" }],
            },
          }
        : null;
    case "get_accio_config":
      return configured("acciowork")
        ? {
            value: {
              config_exists: true,
              config_path: "~/.ai-helper/accio_config.json",
              base_url: "https://bob-api.com/",
              api_key: "preview-key",
              model: "glm-5.3",
              bridge_port: 8787,
            },
          }
        : null;
    case "get_accio_bridge_status":
      return { value: { is_running: !scenario.bridgeDown, port: 8787 } };
    case "start_accio_bridge": {
      localStorage.setItem(PREVIEW_SCENARIO_KEY, JSON.stringify({ ...scenario, bridgeDown: false }));
      return { value: 8787 };
    }
    case "restore_client_to_official": {
      const client = String(args?.client ?? "");
      const app = PREVIEW_RESET_CLIENTS[client];
      if (!app) return null;
      localStorage.setItem(
        PREVIEW_SCENARIO_KEY,
        JSON.stringify({
          ...scenario,
          configured: (scenario.configured ?? []).filter((name) => name !== app),
        }),
      );
      return {
        value: {
          clients: [{ client, status: "cleaned", message: "预览模式：已模拟恢复" }],
          warnings: [],
          requires_restart: false,
        },
      };
    }
    case "set_workbuddy_config":
    case "sync_workbuddy_models":
    case "set_accio_config": {
      const app = cmd === "set_accio_config" ? "acciowork" : "workbuddy";
      localStorage.setItem(
        PREVIEW_SCENARIO_KEY,
        JSON.stringify({
          ...scenario,
          configured: [...new Set([...(scenario.configured ?? []), app])],
        }),
      );
      if (cmd === "sync_workbuddy_models") {
        const p = args as { payload?: { model?: string }; extraModels?: string[] } | undefined;
        return {
          value: {
            written: [p?.payload?.model ?? "glm-5.3", ...(p?.extraModels ?? [])],
            skipped: [],
            removed: [],
          },
        };
      }
      return { value: undefined };
    }
    case "restart_target_app":
      return { value: "预览模式：未真正打开软件" };
    default:
      return null;
  }
}

/** 浏览器预览用的技能广场数据；添加 / 移除会改这份内存状态，刷新后复原 */
const MOCK_SKILL_CLIENTS: SkillClient[] = [
  { id: "bobwork", name: "Bob Work", available: true },
  { id: "workbuddy", name: "WorkBuddy", available: true },
  { id: "codex", name: "Codex / ChatGPT", available: true },
  { id: "claude", name: "Claude Code", available: true },
  { id: "dsh", name: "DeepSeek Harness", available: false },
];

function mockSkill(
  id: string,
  title: string,
  summary: string,
  category: string,
  tags: string[],
  preset: Partial<Record<SkillClientId, SkillTargetStatus>> = {},
): SkillInfo {
  return {
    id,
    title,
    summary,
    category,
    tags,
    version: 1,
    content: `---\nname: ${id}\ndescription: ${summary}\n---\n\n# ${title}\n\n（预览模式下的示例内容）\n`,
    targets: {
      bobwork: "not_installed",
      workbuddy: "not_installed",
      codex: "not_installed",
      claude: "not_installed",
      dsh: "unavailable",
      ...preset,
    },
  };
}

const mockSkills: SkillInfo[] = [
  mockSkill("bob-weekly-report", "周报 / 日报整理", "把零散的工作记录整理成一份条理清楚的周报或日报。", "办公", ["周报", "日报", "工作汇报"]),
  mockSkill("bob-meeting-minutes", "会议纪要", "把会议记录提炼成结论、待办事项和未决问题。", "办公", ["会议", "待办整理", "要点提炼"], {
    workbuddy: "installed",
    codex: "installed",
    claude: "installed",
  }),
  mockSkill("bob-code-review", "代码审查", "按固定清单检查代码改动，按严重程度列出问题。", "编程", ["代码质量", "提交前检查", "排查隐患"], {
    codex: "outdated",
    claude: "conflict",
  }),
  mockSkill("bob-commit-message", "提交说明", "根据当前改动写出规范的 Git 提交说明。", "编程", ["Git", "提交规范", "写说明"], {
    codex: "modified",
  }),
];

function mockSkillAction(args: Record<string, unknown> | undefined, install: boolean): SkillActionResult[] {
  const skill = mockSkills.find((item) => item.id === args?.id);
  if (!skill) throw new Error(`没有这个技能：${String(args?.id)}`);
  const requested = (args?.clients as SkillClientId[] | undefined) ?? [];
  const targets = requested.length
    ? requested
    : MOCK_SKILL_CLIENTS.filter((client) => client.available).map((client) => client.id);
  return targets.map((client) => {
    const name = MOCK_SKILL_CLIENTS.find((item) => item.id === client)?.name ?? client;
    const status = skill.targets[client];
    const fail = (message: string) => ({ client, client_name: name, ok: false, message });
    const done = (next: SkillTargetStatus, message: string) => {
      skill.targets[client] = next;
      return { client, client_name: name, ok: true, message };
    };
    if (status === "unavailable") return fail("这台电脑上没有找到这个软件");
    if (status === "conflict") return fail("已有一个同名技能，不是由 AI Helper 添加的，已保留不动");
    if (install) {
      if (status === "modified") return fail("你修改过这个技能，已保留你的版本；想换回原版请先移除再添加");
      if (status === "installed") return done("installed", "已经是最新的");
      return done("installed", status === "outdated" ? "已更新" : "已添加");
    }
    if (status === "not_installed") return done("not_installed", "本来就没有添加");
    return done("not_installed", status === "modified" ? "已移除；你修改过的版本已备份" : "已移除");
  });
}

function getMockResponse<T>(cmd: string, _args?: Record<string, unknown>): T {
  const scenario = readPreviewScenario();
  if (scenario) {
    const override = previewScenarioResponse(scenario, cmd, _args);
    if (override) return override.value as T;
  }
  switch (cmd) {
    case "list_skill_catalog":
      return structuredClone({ clients: MOCK_SKILL_CLIENTS, skills: mockSkills }) as unknown as T;
    case "install_skill":
      return mockSkillAction(_args, true) as unknown as T;
    case "uninstall_skill":
      return mockSkillAction(_args, false) as unknown as T;
    case "get_credential_status":
    case "confirm_credential_destination":
      return { source: "external", authorized: true, can_confirm: false, origin: String(_args?.destination ?? ""), message: null } as unknown as T;
    case "check_bob_api_network":
      return { reachable: true, latency_ms: 45, checked_at: Date.now() } as unknown as T;
    case "get_codex_config":
      return {
        config_exists: true,
        config_path: "~/.codex/config.toml",
        url: "https://bob-api.com",
        api_key: "",
        model: "gpt-5.6-sol",
      } as unknown as T;
    case "get_claude_config":
      return {
        config_exists: true,
        config_path: "~/.claude/settings.json",
        url: "https://bob-api.com",
        api_key: "",
        model: "claude-sonnet-5-5",
      } as unknown as T;
    case "get_workbuddy_config":
      return {
        config_exists: true,
        config_path: "~/.workbuddy/models.json",
        configured_models: [],
        supported_efforts: [],
      } as unknown as T;
    case "get_dsh_config":
      return {
        is_installed: true,
        is_running: false,
        app_path: "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
        dsh_home: "~/.dsh",
        home_exists: true,
        profiles: ["desktop"],
        selected_profile: "desktop",
        default_profile: "desktop",
        patch_path: "~/.dsh/profiles/desktop/cordis.patch.yml",
        credentials_path: "~/.dsh/.credentials.yaml",
        routes: (["claude", "codex", "domestic"] as const).map((kind) => ({
          kind,
          route: kind === "domestic" ? "aihelper-cn" : `aihelper-${kind}`,
          display_name: kind === "claude" ? "AI Helper · Claude" : kind === "codex" ? "AI Helper · Codex" : "AI Helper · 国产模型",
          api: kind === "claude" ? "anthropic-messages" : kind === "codex" ? "openai-responses" : "openai-completions",
          key_ref: kind === "domestic" ? "AIHELPER_CN_API_KEY" : `AIHELPER_${kind.toUpperCase()}_API_KEY`,
          configured: false,
          api_key: "",
          base_url: kind === "claude" ? "https://bob-api.com/" : "https://bob-api.com/v1",
          models: [],
        })),
        default_model: null,
        external_routes: [],
        official: {
          account_signed_in: false,
          default_is_official: false,
          api_key_route_redirected_to: null,
        },
        read_error: null,
      } as unknown as T;
    case "set_dsh_config":
      return { profile: "desktop", requires_restart: false } as unknown as T;
    case "fetch_dsh_models":
      return [
        "claude-sonnet-5-5",
        "deepseek-v4-pro",
        "deepseek-v4.1-flash",
        "glm-5.3",
        "gpt-6-sol",
        "kimi-k3",
      ] as unknown as T;
    case "classify_dsh_models":
      return ((_args?.models as string[]) ?? []).map((model) => {
        const lower = model.toLowerCase();
        const kind = /claude|anthropic|sonnet/.test(lower)
          ? "claude"
          : /^(gpt-|o1|o3|o4)|codex/.test(lower)
            ? "codex"
            : "domestic";
        const route = { claude: "aihelper-claude", codex: "aihelper-codex", domestic: "aihelper-cn" }[kind];
        return { model, kind, route };
      }) as unknown as T;
    case "get_accio_config":
      return {
        config_exists: true,
        config_path: "~/.ai-helper/accio_config.json",
        base_url: "https://bob-api.com/",
        api_key: "",
        model: "claude-3-7-sonnet",
        bridge_port: 8787,
        official_gateway: "https://phoenix-gw.alibaba.com",
        fallback_official: false,
        prevent_official_leak: true,
        is_installed: false,
        bridge_running: false,
      } as unknown as T;
    case "get_cursor_config":
      return {
        base_url: "https://bob-api.com",
        api_key: "",
        model: "claude-3-7-sonnet",
        config_exists: true,
        config_path: "~/.cursor/config.json",
        is_installed: true,
        bridge_port: 8788,
        bridge_running: false,
      } as unknown as T;
    case "ensure_user_token":
      return {
        id: 1,
        name: String(_args?.name ?? "预览令牌"),
        key: "preview-token",
        status: 1,
        expired_time: -1,
        unlimited_quota: true,
        remain_quota: null,
        group: String(_args?.group ?? "default"),
      } as unknown as T;
    case "reset_all_client_configs":
      return {
        clients: [
          "Codex / ChatGPT",
          "Claude Code",
          "WorkBuddy",
          "Accio Work",
          "Cursor",
        ].map((client) => ({
          client,
          status: "skipped",
          message: "预览模式：未修改本机配置",
        })),
        warnings: ["当前是浏览器预览，未修改本机客户端文件。"],
        requires_restart: true,
      } as unknown as T;
    case "restore_client_to_official":
      return {
        clients: [
          {
            client: String(_args?.client ?? ""),
            status: "skipped",
            message: "预览模式：未修改本机配置",
          },
        ],
        warnings: [],
        requires_restart: false,
      } as unknown as T;
    case "preview_client_restore":
      return {
        clients: [
          {
            client: String(_args?.client ?? ""),
            action: "clean_managed_fields",
            reason: "预览模式示例：只清理 AI Helper 写入的设置",
            files: [],
          },
        ],
      } as unknown as T;
    case "preview_client_reset":
      return {
        clients: [
          {
            client: "Codex / ChatGPT",
            action: "restore_snapshot",
            reason: "预览模式示例：恢复首次接管前的配置",
            files: [
              { path: "~/.codex/config.toml.bak", action: "delete" },
              { path: "~/.codex/config.toml", action: "restore_snapshot" },
            ],
          },
          {
            client: "Claude Code",
            action: "clean_managed_fields",
            reason: "预览模式示例：部分文件在接管后被修改，只清理受管字段，其他内容保留",
            files: [
              { path: "~/.claude/settings.json.bak", action: "skip" },
              { path: "~/.claude/settings.json", action: "clean_managed_fields" },
            ],
          },
          { client: "WorkBuddy", action: "skip", reason: "预览模式：未读取本机配置" },
          {
            client: "Accio Work",
            action: "remove_owned",
            reason: "删除 AI Helper 专用配置与凭据",
            files: [{ path: "~/.ai-helper/accio_config.json", action: "delete" }],
          },
          {
            client: "Cursor",
            action: "restore_cursor_patch",
            reason: "还原 Cursor 接入补丁与状态库路由，并删除 AI Helper 专用配置、凭据和 Agent 工作区授权",
            files: [
              { path: "~/.ai-helper/cursor_config.json", action: "delete" },
              { path: "~/.ai-helper/agent_workspaces.json", action: "delete" },
            ],
          },
        ].map((plan) => ({ files: [], ...plan })),
      } as unknown as T;
    case "list_agent_workspace_requests":
      return [
        { path: "D:\\Projects\\demo-app", requested_at: Math.floor(Date.now() / 1000) },
      ] as unknown as T;
    case "list_agent_workspace_grants":
      return [] as unknown as T;
    case "grant_agent_workspace":
    case "deny_agent_workspace_request":
    case "revoke_agent_workspace":
      return undefined as unknown as T;
    case "get_accio_bridge_status":
      return { is_running: false, port: 8787 } as unknown as T;
    case "start_accio_bridge":
      return 8787 as unknown as T;
    case "stop_accio_bridge":
      return undefined as unknown as T;
    case "get_app_paths":
      return { claude: null, codex: null, chatgpt: null, workbuddy: null, accio: null } as unknown as T;
    case "detect_all_app_paths":
      return [] as unknown as T;
    case "fetch_codex_models":
    case "fetch_claude_models":
      return [
        { id: "gpt-5.6-sol", name: "gpt-5.6-sol" },
        { id: "claude-sonnet-5-5", name: "claude-sonnet-5-5" },
      ] as unknown as T;
    case "get_site_status":
      return {
        password_login_enabled: true,
        password_login_encryption_enabled: false,
        captcha_enabled: true,
        captcha_type: "slide",
        slide_captcha_check: true,
      } as unknown as T;
    case "get_encryption_key":
      return {
        enabled: false,
        kid: "",
        public_key: "",
      } as unknown as T;
    case "generate_captcha":
      return {
        captcha_id: "mock-captcha-id",
        master_image:
          "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='300' height='220'><rect width='300' height='220' fill='%231e293b'/><circle cx='100' cy='100' r='50' fill='%2338bdf8'/><text x='150' y='120' font-size='18' fill='white' text-anchor='middle'>Mock Captcha</text></svg>",
        tile_image:
          "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='70' height='70'><rect width='70' height='70' fill='%2338bdf8' rx='8'/></svg>",
        master_width: 300,
        master_height: 220,
        tile_width: 70,
        tile_height: 70,
        thumb_display_x: 0,
        thumb_display_y: 65,
      } as unknown as T;
    case "verify_captcha":
      return undefined as unknown as T;
    case "login_account":
      return {
        type: "success",
        user: {
          id: 1,
          username: (_args?.payload as LoginPayload)?.username || "mock_user",
          display_name: "Mock User",
          email: "mock_user@example.com",
        },
        access_token: "mock-token",
        access_expires_at: Math.floor(Date.now() / 1000) + 86400,
        session_sid: "mock-sid",
      } as unknown as T;
    case "refresh_auth_session":
      return {
        user: {
          id: 1,
          username: "mock_user",
          display_name: "Mock User",
          email: "mock_user@example.com",
        },
        access_token: "mock-token",
        access_expires_at: Math.floor(Date.now() / 1000) + 86400,
        session_sid: "mock-sid",
      } as unknown as T;
    case "get_auth_state":
      return {
        is_logged_in: false,
        user: null,
      } as unknown as T;
    case "get_user_tokens":
      return [
        {
          id: 101,
          name: "默认全功能 Key",
          key: "sk-mock***101",
          status: 1,
          expired_time: -1,
          unlimited_quota: true,
          remain_quota: 0,
          group: "default",
        },
        {
          id: 102,
          name: "项目专用 Key",
          key: "sk-mock***102",
          status: 1,
          expired_time: -1,
          unlimited_quota: true,
          remain_quota: 0,
          group: "vip",
        },
      ] as unknown as T;
    case "get_token_key":
      return "sk-mock-plain-key-for-preview" as unknown as T;
    case "update_user_token_group": {
      const tokenId = (_args?.tokenId as number) || 101;
      const newGroup = (_args?.newGroup as string) || "default";
      return {
        id: tokenId,
        name: "Mock Key",
        key: "sk-mock***" + tokenId,
        status: 1,
        expired_time: -1,
        unlimited_quota: true,
        remain_quota: 0,
        group: newGroup,
      } as unknown as T;
    }
    case "get_channel_group_overview":
      return [
        {
          group_name: "SVIP-codex",
          success_rate: 100,
          avg_response_time: 1.25,
          has_successful_requests: true,
          total_requests: 120,
          failed_requests: 0,
          trend_points: Array.from({ length: 12 }, (_, i) => ({
            timestamp: Math.floor(Date.now() / 1000) - (11 - i) * 300,
            success_rate: 100,
            avg_response_time: 1.2,
            has_data: true,
            total_requests: 10,
            failed_requests: 0,
          })),
        },
        {
          group_name: "ClaudeCode Kiro-1",
          success_rate: 98.5,
          avg_response_time: 2.1,
          has_successful_requests: true,
          total_requests: 85,
          failed_requests: 1,
          trend_points: Array.from({ length: 12 }, (_, i) => ({
            timestamp: Math.floor(Date.now() / 1000) - (11 - i) * 300,
            success_rate: 98.5,
            avg_response_time: 2.1,
            has_data: true,
            total_requests: 7,
            failed_requests: 0,
          })),
        },
      ] as unknown as T;
    case "get_user_wallet": {
      const quota = 227002749;
      const used_quota = 302207438;
      const quota_usd = quota / 500000;
      const quota_cny = quota_usd / 4.0;
      const used_quota_usd = used_quota / 500000;
      const used_quota_cny = used_quota_usd / 4.0;
      return {
        quota,
        used_quota,
        quota_usd,
        quota_cny,
        used_quota_usd,
        used_quota_cny,
        request_count: 20540,
        group: "svip",
        quota_per_unit: 500000,
        rmb_to_usd_rate: 4.0,
      } as unknown as T;
    }
    case "open_url":
      if (_args && typeof _args.url === "string") {
        window.open(_args.url, "_blank");
      }
      return true as unknown as T;
    case "fetch_latest_installer_info": {
      const appType = (_args?.appType as string) || "acciowork";
      if (appType === "chatgpt") {
        return {
          app_type: "chatgpt",
          app_name: "ChatGPT",
          version: "Microsoft Store 官方最新版",
          download_url: "https://apps.microsoft.com/detail/9NT1R1C2HH7J",
          file_name: "ChatGPT (Microsoft Store)",
          size_bytes: null,
          is_external_store: true,
          store_uri: "ms-windows-store://pdp/?productid=9NT1R1C2HH7J",
          winget_command:
            "winget install --id=9NT1R1C2HH7J --source=msstore --accept-package-agreements --accept-source-agreements",
          official_web_url: "https://chatgpt.com/download",
        } as unknown as T;
      } else if (appType === "workbuddy") {
        return {
          app_type: "workbuddy",
          app_name: "WorkBuddy",
          version: "v5.7.6",
          download_url:
            "https://download.codebuddy.cn/workbuddy/saas/win32-x64-user/WorkBuddy-win32-x64-user-5.7.6.40409493-306add2a.exe",
          file_name: "WorkBuddy-win32-x64-user-5.7.6.exe",
          size_bytes: 125000000,
          is_external_store: false,
          official_web_url: "https://www.workbuddy.cn",
        } as unknown as T;
      } else {
        return {
          app_type: "acciowork",
          app_name: "Accio Work",
          version: "v0.34.5",
          download_url:
            "https://work-download.accio.com/package/v0.34.5/Accio-0.34.5-20261013-0010-win.exe?dl_name=Accio-0.34.5-20261013-0010-win_ec130b61.exe",
          file_name: "Accio-0.34.5-Setup.exe",
          size_bytes: 156000000,
          is_external_store: false,
          official_web_url: "https://www.accio.com/work",
        } as unknown as T;
      }
    }
    case "run_installer_file":
    case "show_file_in_folder":
    case "open_system_uri":
      return undefined as unknown as T;
    case "get_system_diagnostic_info":
      return (typeof navigator !== "undefined" ? `${navigator.platform} (Web Preview)` : "Windows 10 x64") as unknown as T;
    case "submit_feishu_feedback":
      return {
        success: true,
        message: "【Web 预览模式】模拟已向飞书发送反馈卡片",
      } as unknown as T;
    case "get_auto_start_status":
      return false as unknown as T;
    case "set_auto_start_status":
    case "exit_app":
    case "delete_user_token":
    case "update_user_token_status":
      return undefined as unknown as T;
    case "get_token_auto_groups":
    case "get_user_available_groups":
      return ["default", "svip", "SVIP-codex", "ClaudeCode Kiro-1", "Azure Gpt"] as unknown as T;
    case "get_user_usage_logs":
      return {
        items: [
          {
            id: 1,
            created_at: Math.floor(Date.now() / 1000) - 360,
            user_id: 1,
            username: "current_user",
            token_name: "默认全功能 Key",
            model_name: "gpt-5.6-sol",
            quota: 2500,
            prompt_tokens: 380,
            completion_tokens: 120,
            use_time: 850,
            is_stream: true,
            group: "svip",
            channel_id: 1,
            content: "生成代码架构设计",
            log_type: 1,
          },
          {
            id: 2,
            created_at: Math.floor(Date.now() / 1000) - 1800,
            user_id: 1,
            username: "current_user",
            token_name: "项目专用 Key",
            model_name: "claude-3-7-sonnet",
            quota: 4800,
            prompt_tokens: 650,
            completion_tokens: 240,
            use_time: 1420,
            is_stream: true,
            group: "ClaudeCode Kiro-1",
            channel_id: 2,
            content: "重构前端组件样式",
            log_type: 1,
          },
        ],
        total: 2,
        page: 1,
        page_size: 20,
      } as unknown as T;
    case "get_user_usage_stat":
      return {
        quota: 7300,
        prompt_tokens: 1030,
        completion_tokens: 360,
        request_count: 2,
        avg_use_time: 1135,
      } as unknown as T;
    case "get_pricing_data":
      return {
        success: true,
        pricing_version: "mock-local-v1",
        data: [
          {
            model_name: "gpt-5.6-sol",
            vendor_id: 8,
            quota_type: 0,
            model_ratio: 1.0,
            model_price: 0,
            owner_by: "OpenAI",
            completion_ratio: 3.0,
            cache_ratio: 0.1,
            enable_groups: ["default", "svip", "SVIP-codex"],
            supported_endpoint_types: ["openai"],
          },
          {
            model_name: "claude-3-7-sonnet",
            vendor_id: 4,
            quota_type: 0,
            model_ratio: 1.5,
            model_price: 0,
            owner_by: "Anthropic",
            completion_ratio: 5.0,
            cache_ratio: 0.1,
            enable_groups: ["default", "svip", "ClaudeCode Kiro-1"],
            supported_endpoint_types: ["anthropic", "openai"],
          },
          {
            model_name: "deepseek-v3",
            vendor_id: 1,
            quota_type: 0,
            model_ratio: 0.2,
            model_price: 0,
            owner_by: "DeepSeek",
            completion_ratio: 4.0,
            cache_ratio: 0.05,
            enable_groups: ["default", "svip", "SVIP专属国产福利"],
            supported_endpoint_types: ["openai"],
          },
          {
            model_name: "deepseek-r1",
            vendor_id: 1,
            quota_type: 0,
            model_ratio: 0.4,
            model_price: 0,
            owner_by: "DeepSeek",
            completion_ratio: 4.0,
            cache_ratio: 0.05,
            enable_groups: ["default", "svip", "SVIP专属国产福利"],
            supported_endpoint_types: ["openai"],
          },
          {
            model_name: "gpt-4o",
            vendor_id: 8,
            quota_type: 0,
            model_ratio: 1.25,
            model_price: 0,
            owner_by: "OpenAI",
            completion_ratio: 4.0,
            cache_ratio: 0.5,
            enable_groups: ["default", "Azure Gpt", "svip"],
            supported_endpoint_types: ["openai"],
          },
        ],
        group_ratio: {
          default: 1.0,
          svip: 0.8,
          "SVIP-codex": 0.8,
          "SVIP专属GPT": 0.5,
          "ClaudeCode Kiro-1": 0.8,
          "Azure Gpt": 8.0,
        },
        usable_group: {
          default: "默认基础分组 (1.0倍率)",
          svip: "SVIP 专属活动全功能分组 (0.8倍率)",
          "SVIP-codex": "Codex 专属高可用通道 (0.8倍率)",
          "SVIP专属GPT": "SVIP 限时活动低价号池 (0.5倍率)",
          "ClaudeCode Kiro-1": "Kiro 逆向限时福利分组 (0.8倍率)",
          "Azure Gpt": "微软独立高可用资源 (8.0倍率)",
        },
        vendors: [
          { id: 8, name: "OpenAI", icon: "OpenAI" },
          { id: 4, name: "Anthropic", icon: "Claude.Color" },
          { id: 1, name: "DeepSeek", icon: "DeepSeek.Color" },
          { id: 5, name: "Google", icon: "Gemini.Color" },
        ],
        auto_groups: ["default", "svip", "SVIP-codex", "ClaudeCode Kiro-1", "Azure Gpt"],
        user_group: "svip",
        user_available_groups: ["default", "svip", "SVIP-codex", "ClaudeCode Kiro-1"],
      } as unknown as T;
    default:
      return undefined as unknown as T;
  }
}
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) {
    return getMockResponse<T>(cmd, args);
  }
  return tauriInvoke<T>(cmd, args);
}

export async function getAppPaths(): Promise<AppPathsConfig> {
  return invoke<AppPathsConfig>("get_app_paths");
}

export async function saveAppPaths(config: AppPathsConfig): Promise<void> {
  return invoke("save_app_paths", { config });
}

export async function resetAllClientConfigs(): Promise<ResetResult> {
  return invoke<ResetResult>("reset_all_client_configs");
}

export async function previewClientReset(): Promise<ResetPreview> {
  return invoke<ResetPreview>("preview_client_reset");
}

/** 后端恢复模块识别的客户端名称（与 reset.rs 的 CLIENTS 一致）。 */
export type ResetClient =
  | "Codex / ChatGPT"
  | "Claude Code"
  | "WorkBuddy"
  | "Accio Work"
  | "Cursor"
  | "DeepSeek Harness";

/** 只把一款软件恢复为官方，其余软件的配置与连接服务不受影响。 */
export async function restoreClientToOfficial(client: ResetClient): Promise<ResetResult> {
  return invoke<ResetResult>("restore_client_to_official", { client });
}

export async function previewClientRestore(client: ResetClient): Promise<ResetPreview> {
  return invoke<ResetPreview>("preview_client_restore", { client });
}

export type AppType = "claude" | "codex" | "chatgpt" | "workbuddy" | "acciowork" | "cursor" | "dsh";

export async function detectAppPath(
  appType: AppType,
): Promise<DetectedPathInfo> {
  return invoke<DetectedPathInfo>("detect_app_path", { appType });
}

export async function detectAllAppPaths(): Promise<DetectedPathInfo[]> {
  return invoke<DetectedPathInfo[]>("detect_all_app_paths");
}

export async function browseAppPath(
  appType: AppType,
): Promise<string | null> {
  return invoke<string | null>("browse_app_path", { appType });
}

export async function checkAppProcessStatus(
  appType: AppType,
): Promise<boolean> {
  return invoke<boolean>("check_app_process_status", { appType });
}

export async function restartTargetApp(
  appType: AppType,
  customPath?: string,
): Promise<string> {
  return invoke<string>("restart_target_app", { appType, customPath });
}

export async function getCodexConfig(): Promise<AgentConfig> {
  return invoke<AgentConfig>("get_codex_config");
}

export async function setCodexConfig(
  url: string,
  apiKey: string,
  model?: string,
): Promise<void> {
  return invoke("set_codex_config", { url, apiKey, model });
}

export async function getClaudeConfig(): Promise<AgentConfig> {
  return invoke<AgentConfig>("get_claude_config");
}

export async function setClaudeConfig(
  url: string,
  apiKey: string,
  model?: string,
): Promise<void> {
  return invoke("set_claude_config", { url, apiKey, model });
}

export async function getWorkbuddyConfig(): Promise<WorkbuddyUIConfig> {
  return invoke<WorkbuddyUIConfig>("get_workbuddy_config");
}

export async function setWorkbuddyConfig(
  payload: WorkbuddySavePayload,
): Promise<void> {
  return invoke("set_workbuddy_config", { payload });
}

export async function getDshConfig(profile?: string | null): Promise<DshUIConfig> {
  return invoke<DshUIConfig>("get_dsh_config", { profile: profile ?? null });
}

export async function setDshConfig(payload: DshSavePayload): Promise<DshSaveResult> {
  return invoke<DshSaveResult>("set_dsh_config", { payload });
}

/** 该 Key 可用的全部对话模型 ID（已过滤图像/语音/向量等非对话模型） */
export async function fetchDshModels(url: string | null, apiKey: string): Promise<string[]> {
  return invoke<string[]>("fetch_dsh_models", { url, apiKey });
}

/** 查询各模型按协议会写入哪条 aihelper-* 路由 */
export async function classifyDshModels(models: string[]): Promise<DshModelRoute[]> {
  return invoke<DshModelRoute[]>("classify_dsh_models", { models });
}

export interface WorkbuddySyncResult {
  /** 写入（或更新）了的模型 */
  written: string[];
  /** 用户自己配过同名模型，没有覆盖 */
  skipped: string[];
  /** 以前写入、这次分组里已经没有的模型，已清掉 */
  removed: string[];
}

/** 一键配置：一次写入默认模型和分组里的其余模型，并清掉过期的旧模型 */
export async function syncWorkbuddyModels(
  payload: WorkbuddySavePayload,
  extraModels: string[],
): Promise<WorkbuddySyncResult> {
  return invoke<WorkbuddySyncResult>("sync_workbuddy_models", { payload, extraModels });
}

export interface EnvConflict {
  name: string;
  /** 为空表示只在当前登录环境里，应用改不了 */
  file: string | null;
  line: number | null;
}

export type EnvConflictClient = "claude" | "codex";

/** 找出 shell 启动文件里会盖过这里配置的环境变量（Claude Code 与 Codex） */
export async function checkEnvConflicts(client: EnvConflictClient): Promise<EnvConflict[]> {
  return invoke<EnvConflict[]>("check_env_conflicts", { client });
}

/** 把这些行注释掉（先备份），返回实际停用的行数 */
export async function disableEnvConflicts(
  client: EnvConflictClient,
  conflicts: EnvConflict[],
): Promise<number> {
  return invoke<number>("disable_env_conflicts", { client, conflicts });
}

export type SkillClientId = "bobwork" | "workbuddy" | "codex" | "claude" | "dsh";

/** 某个技能在某个软件里的状态 */
export type SkillTargetStatus =
  | "unavailable" // 这台电脑上没有这个软件
  | "not_installed"
  | "installed"
  | "outdated" // 装的是旧版本，可更新
  | "modified" // 用户改过，不会被覆盖
  | "conflict"; // 已有同名技能，不是我们添加的

export interface SkillClient {
  id: SkillClientId;
  name: string;
  available: boolean;
}

export interface SkillInfo {
  id: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  version: number;
  /** SKILL.md 全文 */
  content: string;
  targets: Record<SkillClientId, SkillTargetStatus>;
}

export interface SkillCatalog {
  clients: SkillClient[];
  skills: SkillInfo[];
}

export interface SkillActionResult {
  client: SkillClientId;
  client_name: string;
  ok: boolean;
  message: string;
}

/** 技能广场：内置技能列表，以及每个技能在各软件里的状态 */
export async function listSkillCatalog(): Promise<SkillCatalog> {
  return invoke<SkillCatalog>("list_skill_catalog");
}

/** 把技能添加到这些软件；`clients` 为空表示这台电脑上已有的全部软件 */
export async function installSkill(
  id: string,
  clients: SkillClientId[] = [],
): Promise<SkillActionResult[]> {
  return invoke<SkillActionResult[]>("install_skill", { id, clients });
}

/** 从这些软件里移除由 AI Helper 添加的技能；`clients` 为空表示全部 */
export async function uninstallSkill(
  id: string,
  clients: SkillClientId[] = [],
): Promise<SkillActionResult[]> {
  return invoke<SkillActionResult[]>("uninstall_skill", { id, clients });
}

export async function deleteWorkbuddyModel(
  modelId: string,
): Promise<WorkbuddyModelItem[]> {
  return invoke<WorkbuddyModelItem[]>("delete_workbuddy_model", { modelId });
}

export async function checkBobApiNetwork(): Promise<NetworkStatus> {
  return invoke<NetworkStatus>("check_bob_api_network");
}

export async function testCodexConfig(
  url: string,
  apiKey: string,
  model: string,
): Promise<ApiTestResult> {
  return invoke<ApiTestResult>("test_codex_config", {
    url,
    apiKey,
    model,
  });
}

export async function testClaudeConfig(
  url: string,
  apiKey: string,
  model: string,
): Promise<ApiTestResult> {
  return invoke<ApiTestResult>("test_claude_config", {
    url,
    apiKey,
    model,
  });
}

export async function testCodexStream(
  url: string,
  apiKey: string,
  model: string,
  onEvent: (event: TestStreamEvent) => void,
): Promise<ApiTestResult> {
  if (!isTauri) {
    onEvent({ type: "log", data: { text: "[Web Preview] 模拟发起 Codex 连接测试...", level: "info" } });
    onEvent({ type: "finish", data: { success: true, message: "测试连接成功", latency_ms: 60, status_code: 200 } });
    return { success: true, message: "测试连接成功", latencyMs: 60, statusCode: 200 };
  }
  const channel = new Channel<TestStreamEvent>(onEvent);
  return invoke<ApiTestResult>("test_codex_stream", {
    url,
    apiKey,
    model,
    onEvent: channel,
  });
}

export async function testClaudeStream(
  url: string,
  apiKey: string,
  model: string,
  onEvent: (event: TestStreamEvent) => void,
): Promise<ApiTestResult> {
  if (!isTauri) {
    onEvent({ type: "log", data: { text: "[Web Preview] 模拟发起 Claude 连接测试...", level: "info" } });
    onEvent({ type: "finish", data: { success: true, message: "测试连接成功", latency_ms: 60, status_code: 200 } });
    return { success: true, message: "测试连接成功", latencyMs: 60, statusCode: 200 };
  }
  const channel = new Channel<TestStreamEvent>(onEvent);
  return invoke<ApiTestResult>("test_claude_stream", {
    url,
    apiKey,
    model,
    onEvent: channel,
  });
}

export async function testWorkbuddyStream(
  url: string,
  apiKey: string,
  model: string,
  onEvent: (event: TestStreamEvent) => void,
): Promise<ApiTestResult> {
  if (!isTauri) {
    onEvent({ type: "log", data: { text: "[Web Preview] 模拟发起 WorkBuddy 连接测试...", level: "info" } });
    const failTest = readPreviewScenario()?.failTest;
    if (failTest) {
      const message = "预览模式：模拟模型连不上";
      const statusCode = typeof failTest === "number" ? failTest : 503;
      onEvent({ type: "finish", data: { success: false, message, latency_ms: 60, status_code: statusCode } });
      return { success: false, message, latencyMs: 60, statusCode };
    }
    onEvent({ type: "finish", data: { success: true, message: "测试连接成功", latency_ms: 60, status_code: 200 } });
    return { success: true, message: "测试连接成功", latencyMs: 60, statusCode: 200 };
  }
  const channel = new Channel<TestStreamEvent>(onEvent);
  return invoke<ApiTestResult>("test_workbuddy_stream", {
    url,
    apiKey,
    model,
    onEvent: channel,
  });
}

export async function getAccioConfig(): Promise<AccioConfig> {
  return invoke<AccioConfig>("get_accio_config");
}

export async function setAccioConfig(config: AccioConfig): Promise<void> {
  return invoke("set_accio_config", { config });
}

export async function startAccioBridge(port?: number): Promise<number> {
  return invoke<number>("start_accio_bridge", { port });
}

export async function stopAccioBridge(): Promise<void> {
  return invoke<void>("stop_accio_bridge");
}

export async function getAccioBridgeStatus(): Promise<AccioBridgeStatus> {
  return invoke<AccioBridgeStatus>("get_accio_bridge_status");
}

export async function testAccioStream(
  url: string,
  apiKey: string,
  model: string,
  onEvent: (event: TestStreamEvent) => void,
): Promise<ApiTestResult> {
  if (!isTauri) {
    onEvent({ type: "log", data: { text: "[Web Preview] 模拟发起 Accio Work 连接测试...", level: "info" } });
    onEvent({ type: "finish", data: { success: true, message: "测试连接成功", latency_ms: 60, status_code: 200 } });
    return { success: true, message: "测试连接成功", latencyMs: 60, statusCode: 200 };
  }
  const channel = new Channel<TestStreamEvent>(onEvent);
  return invoke<ApiTestResult>("test_accio_stream", {
    url,
    apiKey,
    model,
    onEvent: channel,
  });
}

export async function testCursorStream(
  url: string,
  apiKey: string,
  model: string,
  onEvent: (event: TestStreamEvent) => void,
): Promise<ApiTestResult> {
  if (!isTauri) {
    onEvent({ type: "log", data: { text: "[Web Preview] 模拟发起 Cursor 连接测试...", level: "info" } });
    onEvent({ type: "finish", data: { success: true, message: "测试连接成功", latency_ms: 60, status_code: 200 } });
    return { success: true, message: "测试连接成功", latencyMs: 60, statusCode: 200 };
  }
  const channel = new Channel<TestStreamEvent>(onEvent);
  return invoke<ApiTestResult>("test_cursor_stream", {
    url,
    apiKey,
    model,
    onEvent: channel,
  });
}

export async function getCursorConfig(): Promise<CursorConfig> {
  return invoke<CursorConfig>("get_cursor_config");
}

export async function setCursorConfig(config: CursorConfig): Promise<void> {
  return invoke("set_cursor_config", { config });
}

export async function startCursorBridge(port?: number): Promise<number> {
  return invoke<number>("start_cursor_bridge", { port });
}

export async function stopCursorBridge(): Promise<void> {
  return invoke<void>("stop_cursor_bridge");
}

export async function getCursorBridgeStatus(): Promise<CursorBridgeStatus> {
  return invoke<CursorBridgeStatus>("get_cursor_bridge_status");
}

export async function getCursorPatchStatus(customPath?: string): Promise<CursorPatchInfo> {
  return invoke<CursorPatchInfo>("get_cursor_patch_status", { customPath });
}

export async function patchCursorClient(
  customPath?: string,
  bridgePort?: number,
): Promise<string> {
  return invoke<string>("patch_cursor_client", { customPath, bridgePort });
}

export async function restoreCursorClient(customPath?: string): Promise<string> {
  return invoke<string>("restore_cursor_client", { customPath });
}

// ==================== Agent Workspace Authorization API ====================

export async function listAgentWorkspaceRequests(): Promise<AgentWorkspaceRequest[]> {
  return invoke<AgentWorkspaceRequest[]>("list_agent_workspace_requests");
}

export async function listAgentWorkspaceGrants(): Promise<AgentWorkspaceGrant[]> {
  return invoke<AgentWorkspaceGrant[]>("list_agent_workspace_grants");
}

export async function grantAgentWorkspace(path: string): Promise<void> {
  return invoke<void>("grant_agent_workspace", { path });
}

export async function denyAgentWorkspaceRequest(path: string): Promise<void> {
  return invoke<void>("deny_agent_workspace_request", { path });
}

export async function revokeAgentWorkspace(path: string): Promise<void> {
  return invoke<void>("revoke_agent_workspace", { path });
}

// ==================== End Agent Workspace Authorization API ====================

export async function fetchCodexModels(
  url: string,
  apiKey: string,
): Promise<FetchedModel[]> {
  return invoke<FetchedModel[]>("fetch_codex_models", { url, apiKey });
}

export async function fetchClaudeModels(
  url: string,
  apiKey: string,
): Promise<FetchedModel[]> {
  return invoke<FetchedModel[]>("fetch_claude_models", { url, apiKey });
}

let lastOpenTime = 0;
let lastOpenUrl = "";

export async function openUrl(url: string): Promise<boolean> {
  const trimmed = url.trim();
  const now = Date.now();
  if (trimmed === lastOpenUrl && now - lastOpenTime < 800) {
    return true;
  }
  lastOpenTime = now;
  lastOpenUrl = trimmed;

  try {
    await invoke("open_url", { url: trimmed });
    return true;
  } catch (err) {
    console.error("Failed to open URL in browser:", err);
    toast.error(`无法打开外部浏览器: ${String(err)}`);
    return false;
  }
}

let lastOpenConfigTime = 0;
let lastOpenConfigPath = "";

export async function openConfigFile(path: string): Promise<boolean> {
  const trimmed = path.trim();
  if (!trimmed) {
    toast.error("配置文件路径为空");
    return false;
  }
  const now = Date.now();
  if (trimmed === lastOpenConfigPath && now - lastOpenConfigTime < 800) {
    return true;
  }
  lastOpenConfigTime = now;
  lastOpenConfigPath = trimmed;

  try {
    await invoke("open_config_file", { path: trimmed });
    return true;
  } catch (err) {
    console.error("Failed to open config file:", err);
    toast.error(`无法打开配置文件: ${String(err)}`);
    return false;
  }
}

export async function executeInTerminal(operationId: string): Promise<string> {
  return invoke<string>("execute_in_terminal", { operationId });
}

export interface CandidateMirror {
  name: string;
  url: string;
}

export type UpdateDownloadEvent =
  | {
      event: "Started";
      data: {
        contentLength?: number;
        source: string;
      };
    }
  | {
      event: "Progress";
      data: {
        chunkLength: number;
        downloaded: number;
        totalBytes: number;
      };
    }
  | {
      event: "SwitchSource";
      data: {
        fromSource: string;
        toSource: string;
        reason: string;
      };
    }
  | {
      event: "Finished";
    };

export async function downloadAndInstallUpdate(
  version: string,
  onEvent: (event: UpdateDownloadEvent) => void,
): Promise<void> {
  if (!isTauri) {
    onEvent({
      event: "Started",
      data: { contentLength: 5000000, source: "Web Preview (模拟高速通道)" },
    });
    for (let i = 1; i <= 5; i++) {
      await new Promise((r) => setTimeout(r, 200));
      onEvent({
        event: "Progress",
        data: {
          chunkLength: 1000000,
          downloaded: i * 1000000,
          totalBytes: 5000000,
        },
      });
    }
    onEvent({ event: "Finished" });
    return;
  }

  const channel = new Channel<UpdateDownloadEvent>(onEvent);
  return tauriInvoke<void>("download_and_install_update", {
    version,
    onEvent: channel,
  });
}

// ── 用户认证与 API Key 凭据管理接口 (PRD 桌面登录方案 B) ──

/**
 * 使用 Web Crypto API 实现符合 PRD 第 6.1 节规范的 RSA-OAEP (SHA-256) 密码加密
 */
export async function encryptPasswordWithRsa(
  password: string,
  publicKeyPem: string,
): Promise<string> {
  const b64 = publicKeyPem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const binaryDer = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  const cryptoKey = await window.crypto.subtle.importKey(
    "spki",
    binaryDer.buffer,
    {
      name: "RSA-OAEP",
      hash: "SHA-256",
    },
    false,
    ["encrypt"],
  );

  const enc = new TextEncoder();
  const cipherBuffer = await window.crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    cryptoKey,
    enc.encode(password),
  );

  return btoa(String.fromCharCode(...new Uint8Array(cipherBuffer)));
}

export async function getSiteStatus(): Promise<SiteStatus> {
  return invoke<SiteStatus>("get_site_status");
}

export async function getEncryptionKey(): Promise<EncryptionKeyData> {
  return invoke<EncryptionKeyData>("get_encryption_key");
}

export async function generateCaptcha(): Promise<CaptchaGenerateData> {
  return invoke<CaptchaGenerateData>("generate_captcha");
}

export async function verifyCaptcha(
  captchaId: string,
  x: number,
  y: number,
): Promise<void> {
  return invoke<void>("verify_captcha", { captchaId, x, y });
}

export async function loginAccount(payload: LoginPayload): Promise<LoginResult> {
  return invoke<LoginResult>("login_account", { payload });
}

export async function login2fa(
  flowToken: string,
  code: string,
): Promise<LoginSuccessData> {
  return invoke<LoginSuccessData>("login_2fa", { flowToken, code });
}

export async function getAuthState(): Promise<CurrentAuthState> {
  return invoke<CurrentAuthState>("get_auth_state");
}

export async function refreshAuthSession(): Promise<LoginSuccessData> {
  return invoke<LoginSuccessData>("refresh_auth_session");
}

export async function logoutAccount(): Promise<void> {
  return invoke<void>("logout_account");
}

/** 默认读取本地缓存（登录期间持久保存，每天回源一次）；force 为 true 时直接回源 */
export async function getUserTokens(all?: boolean, force?: boolean): Promise<TokenItem[]> {
  return invoke<TokenItem[]>("get_user_tokens", { all, force });
}

export async function getTokenKey(tokenId: number): Promise<string> {
  const key = await invoke<string>("get_token_key", { tokenId });
  // 读到明文后记下指纹，之后分组识别可在本地比对，不必再次请求 POST /api/token/:id/key
  void rememberTokenKeyFingerprint(tokenId, key);
  return key;
}

export async function updateUserTokenGroup(
  tokenId: number,
  newGroup: string,
): Promise<TokenItem> {
  return invoke<TokenItem>("update_user_token_group", {
    tokenId,
    newGroup,
  });
}

export async function createUserToken(
  name: string,
  group: string,
): Promise<TokenItem> {
  return invoke<TokenItem>("create_user_token", {
    name,
    group,
  });
}

export async function ensureUserToken(
  name: string,
  group: string,
  preferredTokenId?: number | null,
): Promise<TokenItem> {
  return invoke<TokenItem>("ensure_user_token", {
    name,
    group,
    preferredTokenId,
  });
}

export async function setSelectedToken(
  tokenId?: number | null,
  tokenName?: string | null,
): Promise<void> {
  return invoke<void>("set_selected_token", {
    tokenId: tokenId ?? null,
    tokenName: tokenName ?? null,
  });
}

export async function applyApiKeyToAgents(
  apiKey: string,
  targets: string[] = ["chatgpt", "claude", "workbuddy", "acciowork", "cursor"],
): Promise<Record<string, boolean>> {
  return invoke<Record<string, boolean>>("apply_api_key_to_agents", {
    apiKey,
    targets,
  });
}

export async function getChannelGroupOverview(
  hours: number = 1,
): Promise<ChannelGroupOverview[]> {
  return invoke<ChannelGroupOverview[]>("get_channel_group_overview", { hours });
}

export async function getUserWallet(): Promise<UserWalletInfo> {
  return invoke<UserWalletInfo>("get_user_wallet");
}

export interface TrayClientStatus {
  name: string;
  status: string;
}

/** 把各软件的状态报给系统托盘，并让托盘重新读一次余额；不传 clients 时只刷新余额 */
export async function updateTray(clients?: TrayClientStatus[]): Promise<void> {
  await invoke<void>("update_tray", { clients: clients ?? null });
}

export async function fetchLatestInstallerInfo(appType: string): Promise<AppInstallerInfo> {
  return invoke<AppInstallerInfo>("fetch_latest_installer_info", { appType });
}

export async function downloadInstallerFile(
  appType: string,
  onEvent: (event: AppDownloadEvent) => void,
): Promise<string> {
  if (!isTauri) {
    onEvent({ event: "Started", data: { totalBytes: 156000000, fileName: `${appType}-setup.exe` } });
    for (let i = 1; i <= 5; i++) {
      await new Promise((r) => setTimeout(r, 400));
      onEvent({
        event: "Progress",
        data: { downloaded: i * 31200000, totalBytes: 156000000, percent: i * 20 },
      });
    }
    const mockPath = `C:\\Users\\User\\Downloads\\${appType}-setup.exe`;
    onEvent({
      event: "Finished",
      data: { filePath: mockPath, recordId: `mock-${appType}` },
    });
    return `mock-${appType}`;
  }

  const channel = new Channel<AppDownloadEvent>();
  channel.onmessage = (event) => {
    onEvent(event);
  };
  return tauriInvoke<string>("download_installer_file", { appType, onEvent: channel });
}

export async function runInstallerFile(recordId: string): Promise<void> {
  return invoke("run_installer_file", { recordId });
}

export async function showFileInFolder(filePath: string): Promise<void> {
  return invoke("show_file_in_folder", { filePath });
}

export async function openSystemUri(uriId: string): Promise<void> {
  return invoke("open_system_uri", { uriId });
}

export async function getSystemDiagnosticInfo(): Promise<string> {
  return invoke<string>("get_system_diagnostic_info");
}

export async function submitFeishuFeedback(
  payload: FeishuFeedbackPayload,
): Promise<FeedbackSubmitResult> {
  return invoke<FeedbackSubmitResult>("submit_feishu_feedback", { payload });
}

export async function getAutoStartStatus(): Promise<boolean> {
  return invoke<boolean>("get_auto_start_status");
}

export async function setAutoStartStatus(enabled: boolean): Promise<void> {
  return invoke<void>("set_auto_start_status", { enabled });
}

export async function exitApp(): Promise<void> {
  return invoke<void>("exit_app");
}

export async function deleteUserToken(tokenId: number): Promise<void> {
  return invoke("delete_user_token", { tokenId });
}

export async function updateUserTokenStatus(
  tokenId: number,
  status: number,
): Promise<void> {
  return invoke("update_user_token_status", { tokenId, status });
}

export async function getTokenAutoGroups(): Promise<string[]> {
  return invoke<string[]>("get_token_auto_groups");
}

export async function getUserAvailableGroups(): Promise<string[]> {
  return invoke<string[]>("get_user_available_groups");
}

export async function getUserUsageLogs(
  params: UsageLogQueryParams,
): Promise<UsageLogsResponse> {
  return invoke<UsageLogsResponse>("get_user_usage_logs", { params });
}

export async function getUserUsageStat(
  params: UsageLogQueryParams,
): Promise<UsageStatData> {
  return invoke<UsageStatData>("get_user_usage_stat", { params });
}

export async function getPricingData(): Promise<PricingResponse> {
  return invoke<PricingResponse>("get_pricing_data");
}
