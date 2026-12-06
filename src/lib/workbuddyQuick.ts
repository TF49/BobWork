// WorkBuddy 一键配置：默认把这把密钥所在分组能用的全部对话模型都写进去，
// 用户在 WorkBuddy 的模型列表里可以直接挑，不用回来再配。
import { fetchDshModels, syncWorkbuddyModels, type WorkbuddySyncResult } from "./api";
import type { WorkbuddySavePayload } from "../types";

/**
 * 一键配置的默认模型参数。整批写入时，每个模型的图片、思考和长度上限
 * 由应用按模型名单独设置，这里的能力字段只在单独保存时使用。
 */
export function workbuddyQuickPayload(
  url: string,
  apiKey: string,
  model: string,
): WorkbuddySavePayload {
  return {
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
  };
}

export interface WorkbuddyQuickModels {
  /** 先做连接检查、并作为默认项写入的模型 */
  defaultModel: string;
  /** 检查通过后一并写入的其余模型 */
  extraModels: string[];
  /** 模型列表没拉到时的原因（此时只配置默认模型） */
  fetchError: string | null;
}

/**
 * 取这把密钥可用的全部对话模型。首选模型在列表里就用它做默认项，
 * 否则用列表里的第一个。列表拉不到时退回只配置首选模型。
 */
export async function resolveWorkbuddyQuickModels(
  url: string,
  apiKey: string,
  preferred: string,
): Promise<WorkbuddyQuickModels> {
  const fallback = preferred.trim();
  let models: string[];
  try {
    models = await fetchDshModels(url, apiKey.trim());
  } catch (error) {
    return { defaultModel: fallback, extraModels: [], fetchError: String(error) };
  }
  const unique = Array.from(new Set(models.map((model) => model.trim()).filter(Boolean)));
  if (unique.length === 0) {
    return { defaultModel: fallback, extraModels: [], fetchError: "没有拿到可用的模型列表" };
  }
  const defaultModel = unique.includes(fallback) ? fallback : unique[0];
  return {
    defaultModel,
    extraModels: unique.filter((model) => model !== defaultModel),
    fetchError: null,
  };
}

/**
 * 默认模型已通过检查后，一次写入默认模型和分组里的其余模型：
 * 不覆盖用户自己配的同名模型，并清掉上次写入、这次分组里已经没有的模型。
 */
export async function syncWorkbuddyQuickModels(
  base: WorkbuddySavePayload,
  extraModels: string[],
): Promise<WorkbuddySyncResult> {
  const result = await syncWorkbuddyModels(base, extraModels);
  return {
    written: result?.written ?? [base.model, ...extraModels],
    skipped: result?.skipped ?? [],
    removed: result?.removed ?? [],
  };
}

/** 给用户看的一句话结果，例如「共添加 12 个模型，保留了你自己配置的 1 个同名模型」 */
export function describeWorkbuddySync(result: WorkbuddySyncResult): string {
  const parts = [`共添加 ${result.written.length} 个模型`];
  if (result.skipped.length > 0) {
    parts.push(`保留了你自己配置的 ${result.skipped.length} 个同名模型`);
  }
  if (result.removed.length > 0) {
    parts.push(`移除了 ${result.removed.length} 个已经用不了的旧模型`);
  }
  return parts.join("，");
}
