import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { useAuth } from "../../lib/useAuth";
import { getUserUsageStat } from "../../lib/api";
import { formatPlatformQuota } from "../../lib/quotaDisplay";
import type { UsageStatData } from "../../types";
import { cn } from "../../lib/utils";

const DAYS = 7;

interface DayRow {
  label: string;
  start: number;
  end: number;
  stat: UsageStatData | null;
  failed: boolean;
}

/** 最近 N 天，每天一个 [当天 0 点, 次日 0 点) 的区间；今天截到现在。时间戳单位是秒。 */
function buildDays(): DayRow[] {
  const now = Math.floor(Date.now() / 1000);
  const rows: DayRow[] = [];
  for (let offset = DAYS - 1; offset >= 0; offset--) {
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - offset);
    const start = Math.floor(day.getTime() / 1000);
    rows.push({
      label: offset === 0 ? "今天" : `${day.getMonth() + 1}/${day.getDate()}`,
      start,
      end: Math.min(start + 86400 - 1, now),
      stat: null,
      failed: false,
    });
  }
  return rows;
}

const fmt = (n: number) => n.toLocaleString("zh-CN");

/**
 * 每日 token 用量。数字来自 Bob API 的统计接口（按时间区间汇总），每天查询一次，
 * 逐天串行请求以免触发限流。服务端上线按天聚合接口后应改为一次请求。
 */
export function DailyUsageCard() {
  const { authState } = useAuth();
  const loggedIn = authState.is_logged_in;
  const [rows, setRows] = useState<DayRow[]>(buildDays);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const next = buildDays();
    for (const row of next) {
      try {
        row.stat = await getUserUsageStat({ start_timestamp: row.start, end_timestamp: row.end });
      } catch {
        row.failed = true;
      }
      setRows(next.map((entry) => ({ ...entry })));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (loggedIn) void load();
  }, [loggedIn, load]);

  if (!loggedIn) return null;

  const tokensOf = (row: DayRow) => (row.stat ? row.stat.prompt_tokens + row.stat.completion_tokens : 0);
  const max = Math.max(1, ...rows.map(tokensOf));
  const total = rows.reduce((sum, row) => sum + tokensOf(row), 0);
  const totalRequests = rows.reduce((sum, row) => sum + (row.stat?.request_count ?? 0), 0);
  const anyFailed = rows.some((row) => row.failed);

  return (
    <div className="mb-4 flex-shrink-0 rounded-2xl border border-slate-200/80 bg-white/70 p-4 dark:border-white/10 dark:bg-white/5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <div className="text-sm font-semibold text-slate-800 dark:text-gray-200">每日用量（最近 {DAYS} 天）</div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-gray-400">
            合计 {fmt(total)} token · {fmt(totalRequests)} 次请求 · 数据来自 Bob API
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          title="刷新"
          className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/10"
        >
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
        </button>
      </div>

      <div className="grid grid-cols-7 gap-2">
        {rows.map((row) => {
          const tokens = tokensOf(row);
          const input = row.stat?.prompt_tokens ?? 0;
          const height = Math.round((tokens / max) * 72);
          const inputHeight = tokens > 0 ? Math.round((input / tokens) * height) : 0;
          return (
            <div
              key={row.start}
              className="flex flex-col items-center gap-1"
              title={
                row.failed
                  ? "读取失败"
                  : row.stat
                    ? `输入 ${fmt(input)} · 输出 ${fmt(row.stat.completion_tokens)} · ${fmt(row.stat.request_count)} 次请求 · 消耗点数 ${formatPlatformQuota(row.stat.quota)}`
                    : "读取中"
              }
            >
              <div className="text-[10px] tabular-nums text-slate-500 dark:text-gray-400">
                {row.failed ? "失败" : row.stat ? compact(tokens) : "…"}
              </div>
              <div className="flex h-[72px] w-full items-end justify-center">
                <div className="flex w-full max-w-[36px] flex-col justify-end overflow-hidden rounded-md bg-slate-100 dark:bg-white/10" style={{ height: 72 }}>
                  <div className="w-full bg-sky-300 dark:bg-sky-400/70" style={{ height: height - inputHeight }} />
                  <div className="w-full bg-sky-600 dark:bg-sky-500" style={{ height: inputHeight }} />
                </div>
              </div>
              <div className={cn("text-[11px]", row.label === "今天" ? "font-semibold text-slate-800 dark:text-gray-200" : "text-slate-500 dark:text-gray-400")}>
                {row.label}
              </div>
              <div className="text-[10px] tabular-nums text-slate-400">{row.stat ? `${fmt(row.stat.request_count)} 次` : ""}</div>
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-center gap-4 text-[11px] text-slate-500 dark:text-gray-400">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm bg-sky-600" />
          输入
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm bg-sky-300" />
          输出
        </span>
        {anyFailed && <span className="text-red-500">部分日期读取失败，可稍后刷新</span>}
      </div>
    </div>
  );
}

function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
