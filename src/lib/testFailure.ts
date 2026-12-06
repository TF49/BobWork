// 把连接检查的失败结果翻成一句用户能照着做的话，并指出下一步该点什么，显示在首页卡片上

/** 失败后除了「重试」之外，最该做的那一步 */
export type FailureFix = "topup" | "login" | "change-model";

export interface TestFailure {
  text: string;
  /** 没有比「重试」更合适的动作时为空 */
  fix?: FailureFix;
}

export const FAILURE_FIX_LABELS: Record<FailureFix, string> = {
  topup: "去充值",
  login: "重新登录",
  "change-model": "换个模型",
};

export function classifyTestFailure(result: {
  message?: string | null;
  statusCode?: number | null;
}): TestFailure {
  const code = result.statusCode ?? null;
  const message = (result.message ?? "").trim();
  const lower = message.toLowerCase();
  // 余额不足有时也以 401 / 403 返回，先按文字判断，免得让用户白白重新登录
  if (
    code === 402 ||
    /余额|额度不足|额度已用尽|quota|insufficient|balance/.test(lower)
  ) {
    return { text: "账户余额不足，原来的设置没有变。充值后再试", fix: "topup" };
  }
  if (
    code === 401 ||
    code === 403 ||
    /invalid.*(key|token)|unauthorized|无效的令牌|令牌/.test(lower)
  ) {
    return {
      text: "账号登录已失效或没有权限，原来的设置没有变。重新登录后再试",
      fix: "login",
    };
  }
  if (
    code === 404 ||
    /model.*(not found|does not exist)|no available channel|无可用渠道|模型不存在/.test(
      lower,
    )
  ) {
    return {
      text: "这个模型现在用不了，原来的设置没有变。换一个模型再试",
      fix: "change-model",
    };
  }
  if (code === 429) {
    return {
      text: "请求太频繁，服务器暂时限流了，原来的设置没有变。过一会儿再试",
    };
  }
  if (code !== null && code >= 500) {
    return { text: "服务器暂时出错，原来的设置没有变。过几分钟再试" };
  }
  // 网络层错误已由应用分好类，第一句就是给用户看的
  for (const prefix of [
    "请求超时",
    "找不到服务器",
    "安全连接失败",
    "服务器拒绝连接",
    "连接被中断",
    "代理连接失败",
    "网络连接失败",
  ]) {
    if (message.startsWith(prefix)) {
      return { text: `${message.split("。")[0]}，原来的设置没有变` };
    }
  }
  return { text: "模型暂时连不上，原来的设置没有变" };
}

export function friendlyTestFailure(result: {
  message?: string | null;
  statusCode?: number | null;
}): string {
  return classifyTestFailure(result).text;
}
