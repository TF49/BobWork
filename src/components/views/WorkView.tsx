import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FolderOpen,
  Loader2,
  Play,
  Send,
  Settings2,
  ShieldAlert,
  Square,
  SquarePen,
  Wrench,
  X,
} from "lucide-react";
import { useAuth } from "../../lib/useAuth";
import { fetchDshModels, getTokenKey, getUserTokens, isTauri } from "../../lib/api";
import type { TokenItem } from "../../types";
import { cn } from "../../lib/utils";
import {
  agentCancel,
  agentPrompt,
  agentReply,
  agentResume,
  agentRuntimeStatus,
  agentSetRuntimeLocation,
  agentStart,
  agentStop,
  emptyUsage,
  onAgentEvent,
  onAgentExit,
  onAgentLog,
  reduceChat,
  type ChatItem,
  type RuntimeStatus,
  type UsageTotals,
} from "../../lib/agentRuntime";

const LS_MODEL = "bob_work_model";
const LS_TOKEN = "bob_work_token_id";
const LS_CWD = "bob_work_cwd";

const newSessionId = () => `bw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const fmt = (n: number) => n.toLocaleString("zh-CN");

export function WorkView() {
  const { authState, setLoginModalOpen } = useAuth();
  const loggedIn = authState.is_logged_in;

  const [status, setStatus] = useState<RuntimeStatus | null>(null);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [tokenId, setTokenId] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem(LS_TOKEN));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  });
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState<string>(() => localStorage.getItem(LS_MODEL) ?? "");
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [cwd, setCwd] = useState<string>(() => localStorage.getItem(LS_CWD) ?? "");

  const [items, setItems] = useState<ChatItem[]>([]);
  const [usage, setUsage] = useState<UsageTotals>(emptyUsage);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [input, setInput] = useState("");
  const [showRuntime, setShowRuntime] = useState(false);
  const [nodePath, setNodePath] = useState("");
  const [harnessPath, setHarnessPath] = useState("");
  const [lastLog, setLastLog] = useState<string | null>(null);

  // Key 只放在内存里，不进 state、不进 localStorage。
  const keyRef = useRef<string>("");
  const sessionRef = useRef<string>(newSessionId());
  /** 当前会话是否已经在运行时里有过消息（切模型后需要 resume）。 */
  const sessionStartedRef = useRef(false);
  const stateRef = useRef({ items, usage });
  stateRef.current = { items, usage };
  const listRef = useRef<HTMLDivElement>(null);

  const refreshStatus = useCallback(async () => {
    if (!isTauri) return;
    try {
      const next = await agentRuntimeStatus();
      setStatus(next);
      setNodePath((prev) => prev || next.location.node || "");
      setHarnessPath((prev) => prev || next.location.harness || "");
    } catch (error) {
      toast.error(String(error));
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // 运行时事件
  useEffect(() => {
    if (!isTauri) return;
    const unlisten = [
      onAgentEvent((message) => {
        const { items: nextItems, usage: nextUsage, idle } = reduceChat(
          stateRef.current.items,
          stateRef.current.usage,
          message,
          sessionRef.current,
        );
        stateRef.current = { items: nextItems, usage: nextUsage };
        setItems(nextItems);
        setUsage(nextUsage);
        if (idle !== undefined) setBusy(!idle);
      }),
      onAgentLog((line) => setLastLog(line)),
      onAgentExit(() => {
        setBusy(false);
        void refreshStatus();
      }),
    ];
    return () => {
      unlisten.forEach((promise) => void promise.then((off) => off()));
    };
  }, [refreshStatus]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items]);

  // 登录后读取令牌列表
  useEffect(() => {
    if (!loggedIn) {
      setTokens([]);
      setModels([]);
      keyRef.current = "";
      return;
    }
    let cancelled = false;
    void getUserTokens(true)
      .then((list) => {
        if (cancelled) return;
        const usable = list.filter((token) => token.status === 1);
        setTokens(usable);
        setTokenId((prev) => {
          if (prev && usable.some((token) => token.id === prev)) return prev;
          const preferred = usable.find((token) => token.id === authState.selected_token_id);
          return (preferred ?? usable[0])?.id ?? null;
        });
      })
      .catch((error) => toast.error(`读取令牌失败：${error}`));
    return () => {
      cancelled = true;
    };
  }, [loggedIn, authState.selected_token_id]);

  // 选定令牌后读取它能用的模型
  useEffect(() => {
    if (!loggedIn || !tokenId) return;
    let cancelled = false;
    setLoadingModels(true);
    setModelError(null);
    keyRef.current = "";
    void (async () => {
      try {
        const key = await getTokenKey(tokenId);
        const list = await fetchDshModels(null, key);
        if (cancelled) return;
        keyRef.current = key;
        setModels(list);
        setModel((prev) => (prev && list.includes(prev) ? prev : (list[0] ?? "")));
        localStorage.setItem(LS_TOKEN, String(tokenId));
      } catch (error) {
        if (!cancelled) {
          setModels([]);
          setModelError(String(error));
        }
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loggedIn, tokenId]);

  useEffect(() => {
    if (model) localStorage.setItem(LS_MODEL, model);
  }, [model]);
  useEffect(() => {
    localStorage.setItem(LS_CWD, cwd);
  }, [cwd]);

  const pushNotice = (text: string, tone: "info" | "error" = "error") => {
    const next = [...stateRef.current.items, { kind: "notice" as const, id: `n-${Date.now()}`, text, tone }];
    stateRef.current = { ...stateRef.current, items: next };
    setItems(next);
  };

  /** 确保运行时以当前选择的模型和工作目录在运行；模型变了就重启并恢复会话。 */
  const ensureRuntime = async (): Promise<boolean> => {
    const current = await agentRuntimeStatus();
    const wantCwd = cwd.trim() || current.defaultCwd;
    if (current.running && current.model === model && current.cwd === wantCwd) return true;
    if (!keyRef.current) {
      toast.error("还没有可用的 API Key，请先登录并选择令牌");
      return false;
    }
    setStarting(true);
    try {
      const next = await agentStart({ apiKey: keyRef.current, models, model, cwd: cwd.trim(), baseUrl: null });
      setStatus(next);
      if (sessionStartedRef.current) {
        try {
          await agentResume(sessionRef.current);
        } catch (error) {
          pushNotice(`恢复会话失败，已开始新会话：${error}`);
          sessionRef.current = newSessionId();
          sessionStartedRef.current = false;
        }
      }
      return true;
    } catch (error) {
      pushNotice(`启动运行时失败：${error}`);
      void refreshStatus();
      return false;
    } finally {
      setStarting(false);
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy || starting) return;
    if (!loggedIn) {
      setLoginModalOpen(true);
      return;
    }
    if (!model) {
      toast.error("请先选择模型");
      return;
    }
    setInput("");
    const next = [...stateRef.current.items, { kind: "user" as const, id: `u-${Date.now()}`, text }];
    stateRef.current = { ...stateRef.current, items: next };
    setItems(next);
    if (!(await ensureRuntime())) return;
    setBusy(true);
    try {
      await agentPrompt(sessionRef.current, text);
      sessionStartedRef.current = true;
    } catch (error) {
      setBusy(false);
      pushNotice(`发送失败：${error}`);
    }
  };

  const stop = async () => {
    try {
      await agentCancel(sessionRef.current);
    } catch (error) {
      toast.error(String(error));
    }
  };

  const newSession = () => {
    if (busy) return;
    sessionRef.current = newSessionId();
    sessionStartedRef.current = false;
    stateRef.current = { items: [], usage: emptyUsage() };
    setItems([]);
    setUsage(emptyUsage());
  };

  const answerApproval = async (item: Extract<ChatItem, { kind: "approval" }>, outcome: "allowed-once" | "rejected") => {
    try {
      await agentReply(item.requestId, { outcome });
      const next = stateRef.current.items.map((entry) =>
        entry.kind === "approval" && entry.id === item.id ? { ...entry, outcome } : entry,
      );
      stateRef.current = { ...stateRef.current, items: next };
      setItems(next);
    } catch (error) {
      toast.error(String(error));
    }
  };

  const saveRuntime = async () => {
    try {
      const next = await agentSetRuntimeLocation({ node: nodePath, harness: harnessPath });
      setStatus(next);
      if (next.configured) {
        toast.success("运行时位置已保存");
        setShowRuntime(false);
      }
    } catch (error) {
      toast.error(String(error));
    }
  };

  const selectedToken = useMemo(() => tokens.find((token) => token.id === tokenId), [tokens, tokenId]);
  const runtimeProblem = status && !status.configured ? status.problem : null;

  if (!isTauri) {
    return <div className="p-8 text-sm text-slate-500">对话功能需要在桌面应用中使用。</div>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶栏：令牌、模型、工作目录 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200/70 px-5 py-3 dark:border-white/10">
        <Picker
          label="令牌"
          value={tokenId ? String(tokenId) : ""}
          onChange={(value) => setTokenId(Number(value))}
          disabled={!loggedIn || busy}
          options={tokens.map((token) => ({
            value: String(token.id),
            label: token.group ? `${token.name}（${token.group}）` : token.name,
          }))}
          placeholder={loggedIn ? "没有可用令牌" : "未登录"}
        />
        <Picker
          label="模型"
          value={model}
          onChange={setModel}
          disabled={!loggedIn || busy || loadingModels}
          options={models.map((id) => ({ value: id, label: id }))}
          placeholder={loadingModels ? "读取中…" : "没有可用模型"}
        />
        <label className="flex min-w-[220px] flex-1 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-white/5">
          <FolderOpen size={14} className="shrink-0 text-slate-400" />
          <input
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            disabled={busy}
            placeholder={status?.defaultCwd ? `工作目录（默认 ${status.defaultCwd}）` : "工作目录"}
            className="w-full bg-transparent outline-none placeholder:text-slate-400"
            spellCheck={false}
          />
        </label>
        <button
          type="button"
          onClick={newSession}
          disabled={busy}
          title="新会话"
          className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-40 dark:border-white/10 dark:hover:bg-white/10"
        >
          <SquarePen size={15} />
        </button>
        <button
          type="button"
          onClick={() => setShowRuntime((open) => !open)}
          title="运行时设置"
          className={cn(
            "rounded-lg border p-1.5 hover:bg-slate-50 dark:hover:bg-white/10",
            runtimeProblem
              ? "border-amber-300 text-amber-600"
              : "border-slate-200 text-slate-500 dark:border-white/10",
          )}
        >
          <Settings2 size={15} />
        </button>
      </div>

      {(showRuntime || runtimeProblem) && (
        <div className="border-b border-slate-200/70 bg-amber-50/60 px-5 py-3 text-xs dark:border-white/10 dark:bg-amber-500/10">
          {runtimeProblem && (
            <div className="mb-2 flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>智能体运行时还不可用：{runtimeProblem}</span>
            </div>
          )}
          {status?.bundled && (
            <div className="mb-2 text-slate-600 dark:text-gray-300">
              正在使用应用自带的运行时。下面两项留空即可，只有开发调试时才需要填写。
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input
              value={harnessPath}
              onChange={(event) => setHarnessPath(event.target.value)}
              placeholder="Harness 源码目录，或打包好的运行时可执行文件"
              className="rounded-md border border-slate-200 bg-white px-2 py-1.5 outline-none dark:border-white/10 dark:bg-white/5"
              spellCheck={false}
            />
            <input
              value={nodePath}
              onChange={(event) => setNodePath(event.target.value)}
              placeholder="Node 可执行文件（源码方式运行时需要，24.22 以上）"
              className="rounded-md border border-slate-200 bg-white px-2 py-1.5 outline-none dark:border-white/10 dark:bg-white/5"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={() => void saveRuntime()}
              className="rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900"
            >
              保存
            </button>
          </div>
          {status?.dataDir && <div className="mt-2 text-slate-500">数据目录：{status.dataDir}</div>}
          {lastLog && <div className="mt-1 truncate text-slate-400">运行时日志：{lastLog}</div>}
        </div>
      )}

      {/* 会话 */}
      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {items.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-sm text-slate-400">
            {!loggedIn ? (
              <>
                <div>登录 Bob API 账号后，选择模型即可开始。</div>
                <button
                  type="button"
                  onClick={() => setLoginModalOpen(true)}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900"
                >
                  登录
                </button>
              </>
            ) : modelError ? (
              <div className="max-w-md text-red-500">读取模型失败：{modelError}</div>
            ) : (
              <div>
                {selectedToken ? `当前令牌：${selectedToken.name}` : "请选择令牌"}
                {model ? ` · 模型：${model}` : ""}
                <br />
                在下方输入任务，智能体会在工作目录里执行。
              </div>
            )}
          </div>
        )}
        {items.map((item) => (
          <ChatRow key={item.id} item={item} onApproval={answerApproval} />
        ))}
        {(busy || starting) && (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Loader2 size={13} className="animate-spin" />
            {starting ? "正在启动运行时…" : "正在处理…"}
          </div>
        )}
      </div>

      {/* 输入 */}
      <div className="border-t border-slate-200/70 px-5 py-3 dark:border-white/10">
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder={loggedIn ? "输入任务，Enter 发送，Shift+Enter 换行" : "请先登录"}
            className="min-h-[52px] flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-slate-400 dark:border-white/10 dark:bg-white/5"
          />
          {busy ? (
            <button
              type="button"
              onClick={() => void stop()}
              className="flex h-[52px] items-center gap-1.5 rounded-xl bg-red-500 px-4 text-sm font-medium text-white hover:bg-red-600"
            >
              <Square size={14} fill="currentColor" />
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!input.trim() || starting}
              className="flex h-[52px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40 dark:bg-white dark:text-slate-900"
            >
              {starting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              发送
            </button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
          <span className="flex items-center gap-1">
            <Play size={10} />
            {status?.running ? `运行中 · ${status.model}` : "运行时未启动"}
          </span>
          <span>
            本会话：{fmt(usage.requests)} 次请求 · 输入 {fmt(usage.inputTokens)} · 输出 {fmt(usage.outputTokens)} token
            {usage.cacheReadTokens > 0 ? ` · 缓存命中 ${fmt(usage.cacheReadTokens)}` : ""}
          </span>
          <span>本地估算，账单以用量页为准</span>
          {status?.running && (
            <button type="button" onClick={() => void agentStop().then(refreshStatus)} className="underline">
              关闭运行时
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Picker({
  label,
  value,
  onChange,
  options,
  disabled,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
  placeholder: string;
}) {
  return (
    <label className="relative flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white py-1.5 pl-2.5 pr-7 text-xs dark:border-white/10 dark:bg-white/5">
      <span className="shrink-0 text-slate-400">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled || options.length === 0}
        className="max-w-[220px] appearance-none truncate bg-transparent outline-none disabled:opacity-60"
      >
        {options.length === 0 && <option value="">{placeholder}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown size={13} className="pointer-events-none absolute right-2 text-slate-400" />
    </label>
  );
}

function ChatRow({
  item,
  onApproval,
}: {
  item: ChatItem;
  onApproval: (item: Extract<ChatItem, { kind: "approval" }>, outcome: "allowed-once" | "rejected") => void;
}) {
  if (item.kind === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-slate-900 px-3.5 py-2 text-sm text-white dark:bg-white dark:text-slate-900">
          {item.text}
        </div>
      </div>
    );
  }
  if (item.kind === "assistant") {
    return (
      <div className="max-w-[88%] space-y-1.5">
        {item.thinking && (
          <details className="text-xs text-slate-400">
            <summary className="cursor-pointer select-none">思考过程</summary>
            <div className="mt-1 whitespace-pre-wrap border-l-2 border-slate-200 pl-2 dark:border-white/10">
              {item.thinking}
            </div>
          </details>
        )}
        {(item.text || item.streaming) && (
          <div className="whitespace-pre-wrap rounded-2xl rounded-bl-md bg-slate-100 px-3.5 py-2 text-sm text-slate-800 dark:bg-white/10 dark:text-slate-100">
            {item.text}
            {item.streaming && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-slate-400 align-middle" />}
          </div>
        )}
      </div>
    );
  }
  if (item.kind === "tool") {
    return (
      <details className="max-w-[88%] rounded-xl border border-slate-200 bg-white text-xs dark:border-white/10 dark:bg-white/5">
        <summary className="flex cursor-pointer select-none items-center gap-1.5 px-3 py-2">
          <Wrench size={12} className="text-slate-400" />
          <span className="font-medium">{item.name}</span>
          {item.result === undefined ? (
            <Loader2 size={11} className="animate-spin text-slate-400" />
          ) : item.isError ? (
            <X size={12} className="text-red-500" />
          ) : (
            <Check size={12} className="text-emerald-500" />
          )}
          <span className="truncate text-slate-400">{item.args.slice(0, 120)}</span>
        </summary>
        <div className="space-y-2 border-t border-slate-100 px-3 py-2 dark:border-white/10">
          <pre className="overflow-x-auto whitespace-pre-wrap break-all text-slate-500">{item.args}</pre>
          {item.result !== undefined && (
            <pre
              className={cn(
                "max-h-64 overflow-auto whitespace-pre-wrap break-all",
                item.isError ? "text-red-500" : "text-slate-700 dark:text-slate-200",
              )}
            >
              {item.result || "（无输出）"}
            </pre>
          )}
        </div>
      </details>
    );
  }
  if (item.kind === "approval") {
    return (
      <div className="max-w-[88%] rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs dark:border-amber-500/40 dark:bg-amber-500/10">
        <div className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-200">
          <ShieldAlert size={13} />
          需要你的批准：{item.toolName}
        </div>
        {item.reason && <div className="mt-1 text-amber-700 dark:text-amber-300">{item.reason}</div>}
        {item.outcome ? (
          <div className="mt-2 text-slate-500">{item.outcome === "allowed-once" ? "已允许这一次" : "已拒绝"}</div>
        ) : (
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => onApproval(item, "rejected")}
              className="rounded-md border border-slate-300 bg-white px-3 py-1 font-medium text-slate-700 hover:bg-slate-50"
            >
              拒绝
            </button>
            <button
              type="button"
              onClick={() => onApproval(item, "allowed-once")}
              className="rounded-md bg-amber-600 px-3 py-1 font-medium text-white hover:bg-amber-700"
            >
              允许这一次
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={cn("text-center text-xs", item.tone === "error" ? "text-red-500" : "text-slate-400")}>
      {item.text}
    </div>
  );
}
