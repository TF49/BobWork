// 社群入口（QQ 群 / 微信群 / 抖音）的名称和账号由管理员在后台配置，
// 应用联网读取并缓存，自身不内置任何渠道。应用里不显示二维码（后台配置的
// 二维码图片不会被读取）：一个填了名称或账号的启用渠道都没有时，列表为空，
// 「加入社群」的入口整体不显示。
import { useEffect, useState } from "react";

export type CommunityChannelId = "qq" | "wechat" | "douyin";

export interface CommunityChannel {
  id: CommunityChannelId;
  /** 群名称或抖音名称 */
  name: string;
  /** 群号、微信号或抖音号；可为空 */
  account: string;
  /** 账号下方的一句说明；为空时用默认文案 */
  hint: string;
}

export const COMMUNITY_CHANNEL_META: Record<
  CommunityChannelId,
  { title: string; accountLabel: string; defaultHint: string }
> = {
  qq: { title: "QQ 群", accountLabel: "群号", defaultHint: "在 QQ 里搜索群号，加入售后服务群" },
  wechat: { title: "微信群", accountLabel: "微信号", defaultHint: "在微信里搜索微信号，添加后拉你进群" },
  douyin: { title: "抖音", accountLabel: "抖音号", defaultHint: "在抖音里搜索抖音号，关注我们" },
};

const CHANNEL_ORDER: CommunityChannelId[] = ["qq", "wechat", "douyin"];
const CACHE_KEY = "ai_helper_community_config";
const TELEMETRY_SERVER_URL_KEY = "ai_helper_telemetry_server_url";
const REPORT_PATH = /\/api\/telemetry\/report\/?$/;
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;
// 联网失败时缓存最多沿用 7 天：过期后不再展示旧的群信息（群可能已解散或换号）
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TEXT_LIMITS = { name: 40, account: 60, hint: 80 } as const;

function configEndpoint(): string {
  let reportUrl = "";
  try {
    reportUrl = localStorage.getItem(TELEMETRY_SERVER_URL_KEY) ?? "";
  } catch {}
  const envBase = import.meta.env?.VITE_TELEMETRY_SERVER_URL as string | undefined;
  const base = reportUrl
    ? reportUrl.replace(REPORT_PATH, "")
    : (envBase ?? "https://monitor.bob-api.com");
  return `${base.replace(/\/+$/, "")}/api/app-config/community`;
}

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  // 只当纯文字展示：去掉控制字符并截断
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, limit);
}

/**
 * 把后台返回的内容规整成可展示的渠道列表。后台内容不可信：
 * 字段只取文字，二维码图片一律忽略。
 * 显示规则：渠道已启用，且填了名称或账号才显示。
 */
export function parseCommunityChannels(payload: unknown): CommunityChannel[] {
  const raw = (payload as { channels?: unknown } | null)?.channels;
  if (!Array.isArray(raw)) return [];
  const channels: CommunityChannel[] = [];
  for (const id of CHANNEL_ORDER) {
    const item = raw.find((entry) => (entry as { id?: unknown } | null)?.id === id) as
      | Record<string, unknown>
      | undefined;
    if (!item || item.enabled !== true) continue;
    const name = cleanText(item.name, TEXT_LIMITS.name);
    const account = cleanText(item.account, TEXT_LIMITS.account);
    if (!name && !account) continue;
    channels.push({
      id,
      // 没填名称时用渠道名（「微信群」「抖音」）顶上
      name: name || COMMUNITY_CHANNEL_META[id].title,
      account,
      hint: cleanText(item.hint, TEXT_LIMITS.hint),
    });
  }
  return channels;
}

interface CachedConfig {
  fetchedAt: number;
  config: unknown;
}

function readCache(): CachedConfig | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedConfig;
    return typeof parsed?.fetchedAt === "number" ? parsed : null;
  } catch {
    return null;
  }
}

function isCacheExpired(cached: CachedConfig, now = Date.now()): boolean {
  // 时间戳明显在未来（时钟被改过或数据被篡改）也按过期处理
  return now - cached.fetchedAt > CACHE_MAX_AGE_MS || cached.fetchedAt - now > CACHE_MAX_AGE_MS;
}

function channelsFromCache(): CommunityChannel[] {
  const cached = readCache();
  if (!cached || isCacheExpired(cached)) return [];
  return parseCommunityChannels(cached.config);
}

let inFlight: Promise<CommunityChannel[]> | null = null;

/** 联网读取最新配置；失败时保留已有缓存。并发调用共用同一次请求。 */
export function refreshCommunityChannels(): Promise<CommunityChannel[]> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      const response = await fetch(configEndpoint(), {
        // 公开接口：不带任何凭据
        credentials: "omit",
        signal: controller.signal,
      }).finally(() => window.clearTimeout(timer));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { success?: boolean; config?: unknown };
      if (!body.success) throw new Error("unexpected response");
      try {
        localStorage.setItem(
          CACHE_KEY,
          JSON.stringify({ fetchedAt: Date.now(), config: body.config } satisfies CachedConfig),
        );
      } catch {
        // 缓存写不进去（例如空间不足）不影响本次展示
      }
      return parseCommunityChannels(body.config);
    } catch (error) {
      console.warn("读取社群配置失败，沿用已有内容:", error);
      return channelsFromCache();
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * 社群渠道列表：先用缓存立即展示；挂载时以及 `refreshKey` 变化时
 * （例如打开弹窗），如果缓存已过期就联网刷新。列表为空表示后台没有可显示的渠道。
 */
export function useCommunityChannels(refreshKey: unknown): CommunityChannel[] {
  const [channels, setChannels] = useState<CommunityChannel[]>(channelsFromCache);

  useEffect(() => {
    const cached = readCache();
    if (cached && !isCacheExpired(cached) && Date.now() - cached.fetchedAt < REFRESH_INTERVAL_MS) {
      return;
    }
    let cancelled = false;
    void refreshCommunityChannels().then((next) => {
      if (!cancelled) setChannels(next);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return channels;
}
