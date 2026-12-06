// 配置 Claude Code / Codex 后检查 shell 启动文件里有没有会盖过新配置的旧环境变量
// （例如以前在 ~/.zshrc 里写过 ANTHROPIC_BASE_URL，或用 CODEX_HOME 换过配置目录）。
// 有就提示，并提供一键停用。
import { toast } from "sonner";
import {
  checkEnvConflicts,
  disableEnvConflicts,
  type EnvConflict,
  type EnvConflictClient,
} from "./api";

const CLIENT_NAMES: Record<EnvConflictClient, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

function shortPath(file: string): string {
  return file.replace(/^\/Users\/[^/]+/, "~").replace(/^\/home\/[^/]+/, "~");
}

export function describeEnvConflicts(
  conflicts: EnvConflict[],
  clientName = "Claude Code",
): string {
  const inFiles = conflicts.filter((item) => item.file);
  const files = Array.from(
    new Set(inFiles.map((item) => shortPath(item.file!))),
  );
  const parts: string[] = [];
  if (files.length > 0) {
    parts.push(`${files.join("、")} 里有 ${inFiles.length} 行旧设置`);
  }
  if (conflicts.some((item) => !item.file)) {
    parts.push("系统环境里也有旧设置");
  }
  return `${parts.join("；")}，从终端打开 ${clientName} 时可能不会用这里刚配置好的模型。`;
}

export async function warnEnvConflicts(
  client: EnvConflictClient,
): Promise<void> {
  const clientName = CLIENT_NAMES[client];
  let conflicts: EnvConflict[];
  try {
    conflicts = (await checkEnvConflicts(client)) ?? [];
  } catch (error) {
    console.warn("环境变量检查失败", error);
    return;
  }
  if (conflicts.length === 0) return;
  const fixable = conflicts.filter((item) => item.file);
  toast.warning(`发现会影响 ${clientName} 的旧设置`, {
    description: describeEnvConflicts(conflicts, clientName),
    duration: 20000,
    action:
      fixable.length > 0
        ? {
            label: "停用旧设置",
            onClick: async () => {
              try {
                const count = await disableEnvConflicts(client, fixable);
                toast.success(`已停用 ${count} 行旧设置`, {
                  description: "原文件已备份为 .bak。重新打开终端后生效。",
                });
              } catch (error) {
                toast.error("没能停用旧设置", { description: String(error) });
              }
            },
          }
        : undefined,
  });
}

export const warnClaudeEnvConflicts = (): Promise<void> =>
  warnEnvConflicts("claude");
