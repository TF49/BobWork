// Bob Work 智能体运行时的前端封装：对应 src-tauri/src/agent_runtime.rs。
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface RuntimeLocation {
  node?: string | null;
  harness?: string | null;
}

export interface RuntimeStatus {
  configured: boolean;
  running: boolean;
  location: RuntimeLocation;
  problem?: string | null;
  bundled: boolean;
  model?: string | null;
  provider?: string | null;
  cwd?: string | null;
  dataDir: string;
  defaultCwd: string;
}

export interface StartPayload {
  baseUrl?: string | null;
  apiKey: string;
  models: string[];
  model: string;
  cwd: string;
}

export const agentRuntimeStatus = () => invoke<RuntimeStatus>("agent_runtime_status");
export const agentSetRuntimeLocation = (location: RuntimeLocation) =>
  invoke<RuntimeStatus>("agent_set_runtime_location", { location });
export const agentStart = (payload: StartPayload) => invoke<RuntimeStatus>("agent_start", { payload });
export const agentStop = () => invoke<void>("agent_stop");
export const agentPrompt = (sessionId: string, text: string) =>
  invoke<{ messageId: string }>("agent_prompt", { sessionId, text });
export const agentResume = (sessionId: string) => invoke<unknown>("agent_resume", { sessionId });
export const agentCancel = (sessionId: string) => invoke<void>("agent_cancel", { sessionId });
export const agentReply = (id: unknown, result: unknown) => invoke<void>("agent_reply", { id, result });

/** 运行时发来的一条 JSON-RPC 消息：通知，或带 id 的请求（审批、提问）。 */
export interface AgentMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method: string;
  params?: any;
}

export const onAgentEvent = (handler: (message: AgentMessage) => void): Promise<UnlistenFn> =>
  listen<AgentMessage>("agent-event", (event) => handler(event.payload));
export const onAgentLog = (handler: (line: string) => void): Promise<UnlistenFn> =>
  listen<{ line: string }>("agent-log", (event) => handler(event.payload.line));
export const onAgentExit = (handler: () => void): Promise<UnlistenFn> =>
  listen("agent-exit", () => handler());

// ── 会话在界面上的表示 ──

export type ChatItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string; thinking: string; streaming: boolean }
  | {
      kind: "tool";
      id: string;
      callId: string;
      name: string;
      args: string;
      result?: string;
      isError?: boolean;
    }
  | {
      kind: "approval";
      id: string;
      requestId: number | string;
      toolName: string;
      reason?: string;
      outcome?: "allowed-once" | "rejected";
    }
  | { kind: "notice"; id: string; text: string; tone: "info" | "error" };

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export const emptyUsage = (): UsageTotals => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
});

const textOf = (content: any): string =>
  Array.isArray(content)
    ? content
        .filter((block) => block?.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("")
    : "";

let seq = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now()}-${++seq}`;

/**
 * 把一条运行时消息折叠进会话列表。纯函数，便于单独测试。
 * 逐字输出来自 bob.stream（桥接插件），其余来自 session.event。
 */
export function reduceChat(
  items: ChatItem[],
  usage: UsageTotals,
  message: AgentMessage,
  sessionId: string,
): { items: ChatItem[]; usage: UsageTotals; idle?: boolean } {
  const params = message.params ?? {};
  if (params.sessionId && params.sessionId !== sessionId) return { items, usage };

  if (message.method === "bob.stream") {
    const frame = params.frame ?? {};
    const streamId = `stream-${frame.attemptId}`;
    if (frame.type === "start") {
      return {
        items: [...items, { kind: "assistant", id: streamId, text: "", thinking: "", streaming: true }],
        usage,
      };
    }
    if (frame.type === "chunk") {
      const chunk = frame.chunk ?? {};
      if (chunk.type === "usage" && chunk.usage) {
        return {
          items,
          usage: {
            requests: usage.requests + 1,
            inputTokens: usage.inputTokens + (chunk.usage.inputTokens ?? 0),
            outputTokens: usage.outputTokens + (chunk.usage.outputTokens ?? 0),
            cacheReadTokens: usage.cacheReadTokens + (chunk.usage.cacheReadTokens ?? 0),
          },
        };
      }
      const isText = chunk.type === "text-delta";
      const isThinking = chunk.type === "thinking-delta" || chunk.type === "reasoning-delta";
      if ((isText || isThinking) && typeof chunk.text === "string") {
        return {
          items: items.map((item) =>
            item.kind === "assistant" && item.id === streamId
              ? isText
                ? { ...item, text: item.text + chunk.text }
                : { ...item, thinking: item.thinking + chunk.text }
              : item,
          ),
          usage,
        };
      }
      return { items, usage };
    }
    if (frame.type === "end") {
      // 没有任何文字的一步（只调用工具）不留空气泡。
      return {
        items: items
          .filter((item) => !(item.kind === "assistant" && item.id === streamId && !item.text && !item.thinking))
          .map((item) => (item.kind === "assistant" && item.id === streamId ? { ...item, streaming: false } : item)),
        usage,
      };
    }
    return { items, usage };
  }

  if (message.method === "approval/request" && message.id !== undefined) {
    return {
      items: [
        ...items,
        {
          kind: "approval",
          id: nextId("approval"),
          requestId: message.id,
          toolName: String(params.toolName ?? "工具"),
          reason: typeof params.reason === "string" ? params.reason : undefined,
        },
      ],
      usage,
    };
  }

  if (message.method === "session.status") {
    return { items, usage, idle: params.status === "idle" };
  }

  if (message.method === "session.event") {
    const event = params.event ?? {};
    const data = event.data ?? event;
    switch (event.type) {
      case "assistant/message": {
        // 已提交的整条消息：没有收到过逐字输出时（例如插件未加载）用它补上。
        const text = textOf(data.message?.content);
        const last = [...items].reverse().find((item) => item.kind === "assistant");
        if (text && !(last && last.kind === "assistant" && last.text === text)) {
          const streaming = items.some((item) => item.kind === "assistant" && item.streaming);
          if (!streaming) {
            return {
              items: [...items, { kind: "assistant", id: nextId("assistant"), text, thinking: "", streaming: false }],
              usage,
            };
          }
        }
        return { items, usage };
      }
      case "tool/call":
        return {
          items: [
            ...items,
            {
              kind: "tool",
              id: nextId("tool"),
              callId: String(data.callId),
              name: String(data.name),
              args: typeof data.arguments === "string" ? data.arguments : JSON.stringify(data.arguments ?? {}),
            },
          ],
          usage,
        };
      case "tool/result":
        return {
          items: items.map((item) =>
            item.kind === "tool" && item.callId === data.message?.toolCallId
              ? { ...item, result: textOf(data.message?.content), isError: Boolean(data.message?.isError) }
              : item,
          ),
          usage,
        };
      case "turn/end": {
        const reason = data.reason?.kind;
        const closed = items.map((item) =>
          item.kind === "assistant" && item.streaming ? { ...item, streaming: false } : item,
        );
        if (reason === "aborted") {
          return { items: [...closed, { kind: "notice", id: nextId("notice"), text: "已停止", tone: "info" }], usage };
        }
        if (reason && reason !== "completed") {
          return {
            items: [
              ...closed,
              { kind: "notice", id: nextId("notice"), text: `本轮结束：${reason}`, tone: "error" },
            ],
            usage,
          };
        }
        return { items: closed, usage };
      }
      default:
        return { items, usage };
    }
  }

  return { items, usage };
}
