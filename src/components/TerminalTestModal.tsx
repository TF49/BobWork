import { useEffect, useRef, useState } from "react";
import {
  Terminal,
  Check,
  Copy,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Loader2,
  X,
  Clock,
  RotateCcw,
} from "lucide-react";
import {
  OpenAIIcon,
  ClaudeIcon,
  WorkbuddyIcon,
  AccioWorkIcon,
  CursorIcon,
  DeepSeekHarnessIcon,
} from "./BrandIcons";
import { toast } from "sonner";
import {
  setCodexConfig,
  setClaudeConfig,
  setWorkbuddyConfig,
  setAccioConfig,
  setCursorConfig,
  setDshConfig,
  testCodexStream,
  testClaudeStream,
  testWorkbuddyStream,
  testAccioStream,
  testCursorStream,
  startAccioBridge,
  startCursorBridge,
  checkAppProcessStatus,
  restartTargetApp,
} from "../lib/api";
import type { WorkbuddySyncResult } from "../lib/api";
import { describeWorkbuddySync, syncWorkbuddyQuickModels } from "../lib/workbuddyQuick";
import { classifyTestFailure, type FailureFix } from "../lib/testFailure";
import type {
  ApiTestResult,
  TestStreamEvent,
  WorkbuddySavePayload,
  AccioConfig,
  CursorConfig,
  DshSavePayload,
} from "../types";
import { ButtonToLoaderToSuccess } from "./ui/ButtonToLoaderToSuccess";
import { runDshConnectivityTests } from "../lib/dshQuickPayload";


export interface TerminalTestModalProps {
  open: boolean;
  onClose: () => void;
  type: "codex" | "claude" | "workbuddy" | "acciowork" | "cursor" | "dsh";
  url: string;
  apiKey: string;
  model: string;
  workbuddyPayload?: WorkbuddySavePayload;
  /**
   * 一键配置：传入时，检查通过后把默认模型和这些模型一次写入 WorkBuddy
   * （不覆盖用户自己的同名模型，清掉过期的旧模型），结果交给 onWorkbuddySynced。
   */
  workbuddyExtraModels?: string[];
  onWorkbuddySynced?: (result: WorkbuddySyncResult) => void;
  accioPayload?: AccioConfig;
  cursorPayload?: CursorConfig;
  /** DeepSeek Harness：逐个测试已启用的分组路由，全部通过后一次写入 */
  dshPayload?: DshSavePayload;
  onSuccess?: () => void | Promise<void>;
  /** 测试未通过或执行异常时回调（本地配置未被修改或未确认已保存） */
  onFailure?: (message: string, fix?: FailureFix) => void;
  /**
   * 安静模式：照常执行测试与写入，但不渲染终端窗口，也不弹出提示。
   * 首页卡片用它在卡片内显示一句进度；切回 false 即可展开完整技术日志。
   */
  quiet?: boolean;
  isSessionCurrent?: () => boolean;
}

interface LogEntry {
  id: string;
  timestamp: string;
  level: "info" | "success" | "warn" | "error" | "response" | "dim";
  text: string;
}

export function TerminalTestModal({
  open,
  onClose,
  type,
  url,
  apiKey,
  model,
  workbuddyPayload,
  workbuddyExtraModels,
  onWorkbuddySynced,
  accioPayload,
  cursorPayload,
  dshPayload,
  onSuccess,
  onFailure,
  quiet = false,
  isSessionCurrent = () => true,
}: TerminalTestModalProps) {
  // 测试是长流程，期间父组件可能切换安静模式或更换回调，统一读取最新值
  const quietRef = useRef(quiet);
  const onFailureRef = useRef(onFailure);
  useEffect(() => {
    quietRef.current = quiet;
    onFailureRef.current = onFailure;
  });
  const [status, setStatus] = useState<"running" | "success" | "error">(
    "running",
  );
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [latency, setLatency] = useState<number | null>(null);
  const [statusCode, setStatusCode] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);

  // 重启与进程检测状态
  const [chatgptRunning, setChatgptRunning] = useState(false);
  const [codexRunning, setCodexRunning] = useState(false);
  const [claudeRunning, setClaudeRunning] = useState(false);
  const [workbuddyRunning, setWorkbuddyRunning] = useState(false);
  const [accioRunning, setAccioRunning] = useState(false);
  const [cursorRunning, setCursorRunning] = useState(false);
  const [dshRunning, setDshRunning] = useState(false);
  const [restartingTarget, setRestartingTarget] = useState<string | null>(null);
  const [showRestartCard, setShowRestartCard] = useState(false);

  const terminalRef = useRef<HTMLDivElement | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const hasStartedRef = useRef(false);
  // 父组件 onSuccess 的后续同步任务（如 Cursor 补丁挂接），重启前必须等待其完成
  const successTaskRef = useRef<Promise<void> | null>(null);
  const openRef = useRef(open);
  // 用 ref 保存最新 onClose，避免倒计时 effect 因 onClose 引用变化被频繁重触发
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const getNowTime = () => {
    const now = new Date();
    return now.toTimeString().split(" ")[0];
  };

  const addLog = (
    text: string,
    level: "info" | "success" | "warn" | "error" | "response" | "dim" = "info",
  ) => {
    setLogs((prev) => [
      ...prev,
      {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: getNowTime(),
        level,
        text,
      },
    ]);
  };

  // 自动滚动到终端底部
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [logs, streamingText]);

  // 倒计时自动关闭逻辑
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      onCloseRef.current();
      return;
    }
    countdownTimerRef.current = window.setTimeout(() => {
      setCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);

    return () => {
      if (countdownTimerRef.current) {
        clearTimeout(countdownTimerRef.current);
      }
    };
  }, [countdown]);

  const handleRestart = async (
    target: "chatgpt" | "codex" | "claude" | "workbuddy" | "acciowork" | "cursor" | "dsh",
  ) => {
    setRestartingTarget(target);
    const targetName =
      target === "chatgpt"
        ? "ChatGPT 桌面客户端"
        : target === "codex"
          ? "Codex CLI"
          : target === "workbuddy"
            ? "WorkBuddy 客户端"
            : target === "acciowork"
              ? "Accio Work 客户端"
              : target === "cursor"
                ? "Cursor 客户端"
                : target === "dsh"
                  ? "DeepSeek Harness"
                  : "Claude Code CLI";

    // 用户已选择立即重启：停止自动关闭倒计时，避免重启进行中弹窗被卸载
    if (countdownTimerRef.current) {
      clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdown(null);

    addLog(`🚀 正在执行 ${targetName} 重启/拉起流程...`, "info");
    try {
      if (successTaskRef.current) {
        addLog(`⏳ 正在等待配置同步任务完成...`, "dim");
        await successTaskRef.current;
      }
      const customPath =
        target === "cursor" ? cursorPayload?.cursor_path || undefined : undefined;
      const result = await restartTargetApp(target, customPath);
      addLog(`✓ ${result}`, "success");
      addLog(
        `💡 目标应用已拉起，您可以继续测试重启其他应用或点击下方“完成”退出`,
        "dim",
      );
      if (target === "chatgpt") setChatgptRunning(true);
      if (target === "codex") setCodexRunning(true);
      if (target === "claude") setClaudeRunning(true);
      if (target === "workbuddy") setWorkbuddyRunning(true);
      if (target === "acciowork") setAccioRunning(true);
      if (target === "cursor") setCursorRunning(true);
      if (target === "dsh") setDshRunning(true);
      toast.success(`${targetName} 操作成功！`);
      setCountdown(5);
    } catch (err) {
      addLog(`❌ 重启失败: ${err}`, "error");
      toast.error(`重启失败: ${err}`);
      throw err;
    } finally {
      setRestartingTarget(null);
    }
  };

  const runTestAndSave = async () => {
    if (!isSessionCurrent()) return;
    hasStartedRef.current = true;
    // 重置状态
    if (countdownTimerRef.current) {
      clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdown(null);
    successTaskRef.current = null;
    setStatus("running");
    setShowRestartCard(false);
    setRestartingTarget(null);
    setLogs([]);
    setStreamingText("");
    setLatency(null);
    setStatusCode(null);

    const platformName =
      type === "codex"
        ? "ChatGPT (Codex)"
        : type === "workbuddy"
          ? "WorkBuddy"
          : type === "acciowork"
            ? "Accio Work"
            : type === "cursor"
              ? "Cursor IDE"
              : type === "dsh"
                ? "DeepSeek Harness"
                : "Claude Code";
    // Accio Work 根据模型名前缀自动检测使用的协议（与 Rust 端 detect_accio_model_protocol 保持一致）
    const detectAccioProtocol = (m: string): string => {
      const lower = m.trim().toLowerCase();
      if (lower.startsWith("claude")) return "Anthropic Messages → Accio Gemini Bridge";
      const oaiPrefixes = ["gpt-4o", "gpt-4", "gpt-3.5", "gpt-5", "o1-", "o3-", "o4-", "codex-", "chatgpt-"];
      if (oaiPrefixes.some((p) => lower.startsWith(p))) return "OpenAI Responses → Accio Gemini Bridge";
      return "OpenAI Chat Completions → Accio Gemini Bridge";
    };
    const protocolName =
      type === "codex"
        ? "OpenAI Responses Protocol"
        : type === "workbuddy"
          ? "OpenAI Chat Completions Protocol"
          : type === "acciowork"
            ? detectAccioProtocol(model)
            : type === "cursor"
              ? "Cursor Connect-RPC / OpenAI Bridge"
              : type === "dsh"
                ? "按分组协议逐个测试 (Anthropic / OpenAI Responses / Chat Completions)"
                : "Anthropic Messages Protocol";

    addLog(`🚀 启动 ${platformName} 连通性测试与配置流程...`, "info");
    addLog(`目标协议: ${protocolName}`, "dim");
    addLog(`服务端点: ${url}`, "dim");
    addLog(`指定模型: ${model}`, "dim");

    try {
      let testSuccess = false;

      const handleEvent = (event: TestStreamEvent) => {
        if (event.type === "log") {
          addLog(event.data.text, event.data.level);
        } else if (event.type === "chunk") {
          setStreamingText((prev) => prev + event.data.delta);
        } else if (event.type === "finish") {
          testSuccess = event.data.success;
          setLatency(event.data.latency_ms);
          if (event.data.status_code) {
            setStatusCode(event.data.status_code);
          }
        }
      };

      // DeepSeek Harness：模型按协议落到哪几条路由就各测一次，任一失败即不写入
      const runDshTests = async (): Promise<ApiTestResult> => {
        if (!dshPayload) return { success: false, message: "缺少 DeepSeek Harness 配置载荷" };
        return runDshConnectivityTests(
          dshPayload,
          handleEvent,
          (text, level) => addLog(text, level),
          isSessionCurrent,
        );
      };

      let testResult;
      if (type === "dsh") {
        testResult = await runDshTests();
      } else if (type === "codex") {
        testResult = await testCodexStream(
          url,
          apiKey.trim(),
          model.trim(),
          handleEvent,
        );
      } else if (type === "workbuddy") {
        testResult = await testWorkbuddyStream(
          url,
          apiKey.trim(),
          model.trim(),
          handleEvent,
        );
      } else if (type === "acciowork") {
        testResult = await testAccioStream(
          url,
          apiKey.trim(),
          model.trim(),
          handleEvent,
        );
      } else if (type === "cursor") {
        testResult = await testCursorStream(
          url,
          apiKey.trim(),
          model.trim(),
          handleEvent,
        );
      } else {
        testResult = await testClaudeStream(
          url,
          apiKey.trim(),
          model.trim(),
          handleEvent,
        );
      }

      if (testResult.latencyMs !== undefined && testResult.latencyMs !== null) {
        setLatency(testResult.latencyMs);
      }
      if (
        testResult.statusCode !== undefined &&
        testResult.statusCode !== null
      ) {
        setStatusCode(testResult.statusCode);
      }
      testSuccess = testResult.success;

      if (!openRef.current || !isSessionCurrent()) return;

      if (testSuccess) {
        if (!isSessionCurrent()) return;
        // 保存配置
        if (type === "codex") {
          addLog(`💾 正在备份并更新 ~/.codex/config.toml 与环境变量...`, "info");
          if (!isSessionCurrent()) return;
          await setCodexConfig(url, apiKey.trim(), model.trim());
          addLog(`✓ 配置文件 ~/.codex/config.toml 已更新 (旧配置已备份至 .bak)`, "success");
          addLog(`✓ CUSTOM_OPENAI_API_KEY 已更新；独立终端的持久化方式取决于操作系统`, "success");
        } else if (type === "workbuddy") {
          addLog(
            `💾 正在将配置保存至本地 models.json (多模型拼接保存)...`,
            "info",
          );
          if (workbuddyPayload && workbuddyExtraModels) {
            if (!isSessionCurrent()) return;
            const result = await syncWorkbuddyQuickModels(workbuddyPayload, workbuddyExtraModels);
            addLog(`✓ ${describeWorkbuddySync(result)}`, "success");
            if (result.skipped.length > 0) {
              addLog(`  没有改动你自己配置的：${result.skipped.join("、")}`, "dim");
            }
            onWorkbuddySynced?.(result);
          } else if (workbuddyPayload) {
            if (!isSessionCurrent()) return;
            await setWorkbuddyConfig(workbuddyPayload);
          } else {
            if (!isSessionCurrent()) return;
            await setWorkbuddyConfig({
              url,
              api_key: apiKey.trim(),
              model: model.trim(),
              supports_tool_call: true,
              supports_images: true,
              supports_reasoning: true,
              only_reasoning: false,
              can_disable_thinking: true,
              use_custom_protocol: false,
              default_effort: null,
              supported_efforts: ["medium"],
              max_input_tokens: 262144,
              max_output_tokens: 32768,
            });
          }
          addLog(
            `✓ 配置文件 ~/.workbuddy/models.json 已成功写入 (支持多模型共存，自动双向兼容 ~/.workbuddy-ai)`,
            "success",
          );
          addLog(`💡 WorkBuddy 已通过内部热重载机制自动感知新模型`, "info");
        } else if (type === "acciowork") {
          addLog(`💾 正在将配置写入本地 ~/.ai-helper/accio_config.json...`, "info");
          const payload: AccioConfig = accioPayload || {
            base_url: url,
            api_key: apiKey.trim(),
            model: model.trim(),
            bridge_port: 8787,
            official_gateway: "https://phoenix-gw.alibaba.com",
            fallback_official: false,
            prevent_official_leak: true,
          };
          if (!isSessionCurrent()) return;
          await setAccioConfig(payload);
          addLog(`✓ 配置文件 ~/.ai-helper/accio_config.json 已成功写入`, "success");
          addLog(`🔌 正在唤醒/刷新本地 Bridge 中继网关服务...`, "info");
          // 写入期间账号或会话可能已切换；过期会话不再启动 Bridge
          if (!isSessionCurrent()) return;
          try {
            const port = await startAccioBridge(payload.bridge_port);
            addLog(`✓ 本地中继网关已就绪，监听于 http://127.0.0.1:${port}`, "success");
          } catch (bridgeErr) {
            addLog(`⚠️ Bridge 启动告警: ${bridgeErr}`, "warn");
          }
        } else if (type === "dsh") {
          if (!dshPayload) throw new Error("缺少 DeepSeek Harness 配置载荷");
          addLog(`💾 正在写入 DeepSeek Harness 配置档案与凭据 (与 DeepSeek Harness 共用写锁)...`, "info");
          if (!isSessionCurrent()) return;
          const saved = await setDshConfig(dshPayload);
          addLog(
            `✓ 已写入 ~/.dsh/profiles/${saved.profile}/cordis.patch.yml (${dshPayload.models.length} 个模型，按协议分配到 aihelper-* 路由)`,
            "success",
          );
          addLog(
            `✓ 已写入 ~/.dsh/.credentials.yaml (仅 AIHELPER_* 密钥引用；DeepSeek 官方账号登录与官方 API Key 未改动)`,
            "success",
          );
          if (!dshPayload.default_model) {
            addLog(`💡 默认模型保持不变（未覆盖您选择的 DeepSeek 官方模型）`, "dim");
          }
        } else if (type === "cursor") {
          addLog(`💾 正在将配置写入本地 ~/.ai-helper/cursor_config.json...`, "info");
          const payload: CursorConfig = cursorPayload || {
            base_url: url.trim(),
            api_key: apiKey.trim(),
            model: model.trim() || "claude-3-7-sonnet",
            bridge_port: 8969,
            auto_start_bridge: true,
            cursor_path: null,
          };
          if (!isSessionCurrent()) return;
          await setCursorConfig(payload);
          addLog(`✓ 配置文件 ~/.ai-helper/cursor_config.json 已成功写入`, "success");
          addLog(`🔌 正在唤醒/刷新本地 Cursor Connect-RPC Bridge 中继服务...`, "info");
          // 写入期间账号或会话可能已切换；过期会话不再启动 Bridge
          if (!isSessionCurrent()) return;
          try {
            const port = await startCursorBridge(payload.bridge_port);
            addLog(`✓ 本地中继网关已就绪，监听于 http://127.0.0.1:${port}`, "success");
          } catch (bridgeErr) {
            addLog(`⚠️ Bridge 启动告警: ${bridgeErr}`, "warn");
          }
        } else {
          addLog(`💾 正在备份旧配置并纯净写入 ~/.claude/settings.json...`, "info");
          if (!isSessionCurrent()) return;
          await setClaudeConfig(url, apiKey.trim(), model.trim());
          addLog(`✓ 配置文件 ~/.claude/settings.json 已清除旧内容并纯净写入 (旧配置已备份至 .bak)`, "success");
          addLog(
            `✓ Claude 代理环境变量与 Token 已更新`,
            "success",
          );
        }

        // 探测目标客户端运行状态
        addLog(`🔍 正在检查目标应用与 CLI 运行状态...`, "dim");
        let anyRunning = false;
        if (type === "codex") {
          const [gRun, xRun] = await Promise.all([
            checkAppProcessStatus("chatgpt").catch(() => false),
            checkAppProcessStatus("codex").catch(() => false),
          ]);
          setChatgptRunning(gRun);
          setCodexRunning(xRun);
          anyRunning = gRun || xRun;
          if (gRun) addLog(`💡 检测到 ChatGPT 桌面客户端正在运行中`, "info");
          if (xRun) addLog(`💡 检测到 Codex CLI 正在运行中`, "info");
          if (!gRun && !xRun)
            addLog(
              `💡 当前未检测到运行中的 ChatGPT 客户端或 Codex 进程`,
              "dim",
            );
        } else if (type === "workbuddy") {
          const wbRun = await checkAppProcessStatus("workbuddy").catch(
            () => false,
          );
          setWorkbuddyRunning(wbRun);
          anyRunning = wbRun;
          if (wbRun)
            addLog(
              `💡 检测到 WorkBuddy 正在运行中 (新模型已实时热重载)`,
              "info",
            );
          else addLog(`💡 当前未检测到运行中的 WorkBuddy 进程`, "dim");
        } else if (type === "acciowork") {
          const aRun = await checkAppProcessStatus("acciowork").catch(() => false);
          setAccioRunning(aRun);
          anyRunning = aRun;
          if (aRun) addLog(`💡 检测到 Accio Work 客户端正在运行中`, "info");
          else addLog(`💡 当前未检测到运行中的 Accio Work 进程`, "dim");
        } else if (type === "dsh") {
          const dRun = await checkAppProcessStatus("dsh").catch(() => false);
          setDshRunning(dRun);
          anyRunning = dRun;
          if (dRun)
            addLog(`💡 检测到 DeepSeek Harness 正在运行中，需重启后加载新的分组路由`, "warn");
          else addLog(`💡 当前未检测到运行中的 DeepSeek Harness 进程`, "dim");
        } else if (type === "cursor") {
          const curRun = await checkAppProcessStatus("cursor").catch(() => false);
          setCursorRunning(curRun);
          anyRunning = curRun;
          if (curRun) addLog(`💡 检测到 Cursor IDE 客户端正在运行中`, "info");
          else addLog(`💡 当前未检测到运行中的 Cursor 进程`, "dim");
        } else {
          const cRun = await checkAppProcessStatus("claude").catch(() => false);
          setClaudeRunning(cRun);
          anyRunning = cRun;
          if (cRun) addLog(`💡 检测到 Claude Code CLI 正在运行中`, "info");
          else addLog(`💡 当前未检测到运行中的 Claude Code 进程`, "dim");
        }

        if (!openRef.current) return;

        if (!anyRunning) {
          // 当前未在运行客户端，无需强制重启，8秒后自动关闭
          setCountdown(8);
        }

        addLog(
          `👉 配置部署成功！请在下方确认是否立即重启客户端生效`,
          "info",
        );
        setStatus("success");
        setShowRestartCard(true);
        if (!quietRef.current) {
          toast.success(`${platformName} 连通性测试通过，配置已成功保存！`);
        }
        // 在所有本地状态更新完成后再通知父组件（避免父组件立即重渲染导致倒计时 effect 冲突）
        successTaskRef.current = Promise.resolve()
          .then(async () => {
            if (isSessionCurrent()) await onSuccess?.();
          })
          .catch((e) => {
            console.warn("配置成功后的同步任务异常:", e);
          });
      } else {
        if (!openRef.current) return;
        setStatus("error");
        addLog(
          `✗ 连通性测试未通过，本地配置未修改。请根据提示调整配置后重试。`,
          "error",
        );
        if (!quietRef.current) toast.error(`连通性测试失败，未保存配置`);
        const failure = classifyTestFailure(testResult ?? {});
        onFailureRef.current?.(failure.text, failure.fix);
      }
    } catch (err) {
      if (!openRef.current) return;
      setStatus("error");
      const msg = err instanceof Error ? err.message : String(err);
      addLog(`❌ 执行过程发生异常: ${msg}`, "error");
      addLog(`✗ 未确认本地配置已保存，请重新读取配置后再试。`, "error");
      if (!quietRef.current) toast.error(`测试异常: ${msg}`);
      onFailureRef.current?.(msg);
    }
  };

  useEffect(() => {
    if (open) {
      if (!hasStartedRef.current) {
        hasStartedRef.current = true;
        void runTestAndSave();
      }
    } else {
      hasStartedRef.current = false;
      setShowRestartCard(false);
      setRestartingTarget(null);
      setCountdown(null);
      setLogs([]);
      setStreamingText("");
      setLatency(null);
      setStatusCode(null);
      if (countdownTimerRef.current) {
        clearTimeout(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleCopyLogs = async () => {
    try {
      const fullText = logs
        .map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] ${l.text}`)
        .join("\n");
      await navigator.clipboard.writeText(fullText);
      setCopied(true);
      toast.success("已复制完整终端测试日志");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("复制失败");
    }
  };

  if (!open || quiet) return null;

  return (
    <div className="fixed inset-0 top-11 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-2xl rounded-2xl border border-slate-700/80 dark:border-white/10 bg-[#0d1117] text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-slide-up">
        {/* ── 顶部终端装饰标题栏 (macOS 风格) ── */}
        <div className="flex items-center justify-between px-4 py-3 bg-[#161b22] border-b border-[#30363d] flex-shrink-0">
          <div className="flex items-center gap-3">
            {/* macOS 红黄绿圆点 */}
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-[#ff5f56] border border-[#e0443e]/60 shadow-xs inline-block" />
              <span className="w-3 h-3 rounded-full bg-[#ffbd2e] border border-[#dea123]/60 shadow-xs inline-block" />
              <span className="w-3 h-3 rounded-full bg-[#27c93f] border border-[#1aab29]/60 shadow-xs inline-block" />
            </div>
            <div className="flex items-center gap-2 text-xs font-mono text-slate-300">
              <Terminal size={14} className="text-blue-400" />
              <span className="font-semibold text-slate-200">
                {type === "codex"
                  ? "Codex"
                  : type === "workbuddy"
                    ? "WorkBuddy"
                    : type === "acciowork"
                      ? "Accio Work"
                      : type === "cursor"
                        ? "Cursor IDE"
                        : type === "dsh"
                          ? "DeepSeek Harness"
                          : "Claude Code"}{" "}
                连通性测试与配置部署终端
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {latency !== null && (
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                <Clock size={11} />
                <span>{latency}ms</span>
              </span>
            )}
            {statusCode !== null && (
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                  statusCode >= 200 && statusCode < 300
                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                    : "bg-rose-500/10 text-rose-400 border-rose-500/30"
                }`}
              >
                HTTP {statusCode}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title="关闭窗口"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* ── 终端输出面板 ── */}
        <div className="relative flex-1 bg-[#090d13] p-4 overflow-hidden flex flex-col min-h-[260px]">
          {/* 一键复制浮动按钮 */}
          <button
            type="button"
            onClick={handleCopyLogs}
            className="absolute top-3 right-3 z-10 flex items-center gap-1 px-2.5 py-1 rounded bg-[#21262d] hover:bg-[#30363d] text-slate-300 hover:text-white text-xs font-mono border border-[#30363d] shadow-sm transition-all"
            title="一键复制终端完整输出"
          >
            {copied ? (
              <>
                <Check size={12} className="text-emerald-400" />
                <span className="text-emerald-400">已复制</span>
              </>
            ) : (
              <>
                <Copy size={12} />
                <span>复制日志</span>
              </>
            )}
          </button>

          {/* 终端滚屏区 */}
          <div
            ref={terminalRef}
            className="flex-1 overflow-y-auto pr-2 font-mono text-xs sm:text-[13px] leading-relaxed select-text space-y-1"
          >
            {logs.map((log) => {
              let colorClass = "text-slate-300";
              if (log.level === "info") colorClass = "text-[#58a6ff]";
              else if (log.level === "success")
                colorClass = "text-[#3fb950] font-medium";
              else if (log.level === "warn") colorClass = "text-[#d29922]";
              else if (log.level === "error")
                colorClass = "text-[#f85149] font-medium";
              else if (log.level === "response") colorClass = "text-[#a5d6ff]";
              else if (log.level === "dim") colorClass = "text-[#8b949e]";

              return (
                <div
                  key={log.id}
                  className="flex items-start gap-2.5 break-all"
                >
                  <span className="text-[#484f58] select-none text-[11px] shrink-0 pt-0.5">
                    [{log.timestamp}]
                  </span>
                  <span className={colorClass}>{log.text}</span>
                </div>
              );
            })}

            {/* 流式增量内容预览 */}
            {streamingText && (
              <div className="flex items-start gap-2.5 break-all text-[#3fb950] bg-emerald-950/20 p-2 rounded border border-emerald-900/40 my-1">
                <span className="text-[#484f58] select-none text-[11px] shrink-0 pt-0.5">
                  [{getNowTime()}]
                </span>
                <div className="whitespace-pre-wrap flex-1">
                  <span>{streamingText}</span>
                  {status === "running" && (
                    <span className="inline-block w-2 h-3.5 ml-1 bg-emerald-400 animate-pulse align-middle" />
                  )}
                </div>
              </div>
            )}

            {/* 运行中终端光标 */}
            {status === "running" && !streamingText && (
              <div className="flex items-center gap-2 pt-1 text-[#8b949e]">
                <span className="text-[#484f58] text-[11px]">
                  [{getNowTime()}]
                </span>
                <span className="text-yellow-400">正在与服务节点通信中</span>
                <span className="inline-block w-2 h-3.5 bg-yellow-400 animate-pulse align-middle" />
              </div>
            )}
          </div>
        </div>

        {/* ── 客户端重启确认引导面板 ── */}
        {status === "success" && showRestartCard && (
          <div className="bg-[#161b22] border-t border-[#30363d] px-5 py-3.5 flex flex-col gap-2.5 flex-shrink-0 animate-fade-in">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <RotateCcw size={14} className="text-amber-400" />
                <span className="text-xs font-semibold text-slate-200">
                  配置已部署成功，是否立即重启客户端应用新配置？
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                {type === "codex"
                  ? chatgptRunning || codexRunning
                    ? "检测到客户端/CLI 运行中"
                    : "当前未运行"
                  : type === "workbuddy"
                    ? workbuddyRunning
                      ? "检测到 WorkBuddy 运行中 (新模型已热重载生效)"
                      : "当前未运行"
                    : type === "acciowork"
                      ? accioRunning
                        ? "检测到 Accio Work 客户端运行中"
                        : "当前未运行"
                      : type === "cursor"
                        ? cursorRunning
                          ? "检测到 Cursor 客户端运行中"
                          : "当前未运行"
                        : type === "dsh"
                          ? dshRunning
                            ? "检测到 DeepSeek Harness 运行中 (重启后生效)"
                            : "当前未运行"
                        : claudeRunning
                          ? "检测到 CLI 运行中"
                          : "当前未运行"}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/5">
              <div className="flex items-center gap-2 flex-wrap">
                {type === "codex" ? (
                  <>
                    <ButtonToLoaderToSuccess
                      accent="emerald"
                      disabled={restartingTarget !== null}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[155px]"
                      idleLabel={
                        <>
                          <OpenAIIcon size={13} />
                          <span>
                            {chatgptRunning
                              ? "重启 ChatGPT 客户端"
                              : "启动 ChatGPT 客户端"}
                          </span>
                        </>
                      }
                      successLabel="ChatGPT 已拉起"
                      resetAfterMs={3000}
                      holdMs={800}
                      onAction={() => handleRestart("chatgpt")}
                    />

                    <ButtonToLoaderToSuccess
                      accent="blue"
                      disabled={restartingTarget !== null}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[155px]"
                      idleLabel={
                        <>
                          <Terminal size={13} />
                          <span>
                            {codexRunning
                              ? "重启 Codex CLI 终端"
                              : "启动 Codex CLI 终端"}
                          </span>
                        </>
                      }
                      successLabel="Codex CLI 已拉起"
                      resetAfterMs={3000}
                      holdMs={800}
                      onAction={() => handleRestart("codex")}
                    />
                  </>
                ) : type === "workbuddy" ? (
                  <ButtonToLoaderToSuccess
                    accent="emerald"
                    disabled={restartingTarget !== null}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[165px]"
                    idleLabel={
                      <>
                        <WorkbuddyIcon size={13} />
                        <span>
                          {workbuddyRunning
                            ? "重启 WorkBuddy 客户端"
                            : "启动 WorkBuddy 客户端"}
                        </span>
                      </>
                    }
                    successLabel="WorkBuddy 已拉起"
                    resetAfterMs={3000}
                    holdMs={800}
                    onAction={() => handleRestart("workbuddy")}
                  />
                ) : type === "acciowork" ? (
                  <ButtonToLoaderToSuccess
                    accent="orange"
                    disabled={restartingTarget !== null}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[165px]"
                    idleLabel={
                      <>
                        <AccioWorkIcon size={13} />
                        <span>
                          {accioRunning
                            ? "重启 Accio Work 客户端"
                            : "启动 Accio Work 客户端"}
                        </span>
                      </>
                    }
                    successLabel="Accio Work 已拉起"
                    resetAfterMs={3000}
                    holdMs={800}
                    onAction={() => handleRestart("acciowork")}
                  />
                ) : type === "cursor" ? (
                  <ButtonToLoaderToSuccess
                    accent="blue"
                    disabled={restartingTarget !== null}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[165px]"
                    idleLabel={
                      <>
                        <CursorIcon size={13} />
                        <span>
                          {cursorRunning
                            ? "重启 Cursor 客户端"
                            : "启动 Cursor 客户端"}
                        </span>
                      </>
                    }
                    successLabel="Cursor 已拉起"
                    resetAfterMs={3000}
                    holdMs={800}
                    onAction={() => handleRestart("cursor")}
                  />
                ) : type === "dsh" ? (
                  <ButtonToLoaderToSuccess
                    accent="blue"
                    disabled={restartingTarget !== null}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[185px]"
                    idleLabel={
                      <>
                        <DeepSeekHarnessIcon size={13} />
                        <span>
                          {dshRunning
                            ? "重启 DeepSeek Harness"
                            : "启动 DeepSeek Harness"}
                        </span>
                      </>
                    }
                    successLabel="DeepSeek Harness 已拉起"
                    resetAfterMs={3000}
                    holdMs={800}
                    onAction={() => handleRestart("dsh")}
                  />
                ) : (
                  <ButtonToLoaderToSuccess
                    accent="purple"
                    disabled={restartingTarget !== null}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium min-w-[165px]"
                    idleLabel={
                      <>
                        <ClaudeIcon size={13} />
                        <span>
                          {claudeRunning
                            ? "重启 Claude Code 终端"
                            : "启动 Claude Code 终端"}
                        </span>
                      </>
                    }
                    successLabel="Claude Code 已拉起"
                    resetAfterMs={3000}
                    holdMs={800}
                    onAction={() => handleRestart("claude")}
                  />
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  toast.info("已保存配置，请稍后手动重启客户端生效");
                  onClose();
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                稍后自行重启
              </button>
            </div>
          </div>
        )}

        {/* ── 底部操作与状态状态栏 ── */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#161b22] border-t border-[#30363d] flex-shrink-0">
          <div className="flex items-center gap-2 text-xs">
            {status === "running" && (
              <>
                <Loader2 size={16} className="animate-spin text-blue-400" />
                <span className="text-slate-300">
                  正在发送探测请求并验证网络握手...
                </span>
              </>
            )}
            {status === "success" && (
              <>
                <CheckCircle2 size={16} className="text-emerald-400" />
                <span className="text-emerald-400 font-medium">
                  测试通过，配置已生效！
                </span>
              </>
            )}
            {status === "error" && (
              <>
                <XCircle size={16} className="text-rose-400" />
                <span className="text-rose-400 font-medium">
                  测试未通过，请检查错误提示
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-3">
            {status === "error" && (
              <button
                type="button"
                onClick={runTestAndSave}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white transition-colors cursor-pointer shadow-xs"
              >
                <RefreshCw size={13} />
                <span>重新测试</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-lg text-xs font-medium transition-colors bg-[#21262d] hover:bg-[#30363d] text-slate-300 hover:text-white border border-[#30363d] cursor-pointer"
            >
              {status === "success"
                ? countdown !== null
                  ? `完成 (${countdown}s)`
                  : "完成"
                : status === "running"
                  ? "取消"
                  : "关闭"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default TerminalTestModal;
