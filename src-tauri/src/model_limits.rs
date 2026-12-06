//! 模型的上下文窗口、输出上限和能力，所有客户端（WorkBuddy、Accio Work、
//! Claude Code、Codex、DeepSeek Harness）共用这一份。
//!
//! 来源优先级：
//! 1. 网关的模型列表本身带了上限（OpenRouter、LiteLLM、vLLM 等会返回
//!    `context_length` / `max_model_len` 之类的字段）——拉列表时记下，最准；
//! 2. 按模型名查下面的规格表（数值取自各厂商官方文档，2026-11 核对）；
//! 3. 都认不出时用保守默认值：上下文 128K、输出 8K、不开图片和思考。
//!
//! 上下文写得比真实值大，客户端会在压缩之前就撞上上限报错；写小了只是提前压缩。
//! 所以拿不准的型号一律取较小的值。

use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// 认不出的模型按这个上下文处理
pub const DEFAULT_CONTEXT: u32 = 128_000;
/// 认不出的模型按这个输出上限处理
pub const DEFAULT_OUTPUT: u32 = 8_192;
/// 写进客户端的输出上限最多到这里。官方上限动辄 128K 以上，但中转渠道
/// 未必都放开，请求的 `max_tokens` 太大会直接被拒；64K 对思考模型也够用。
pub const OUTPUT_WRITE_CAP: u32 = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelLimits {
    /// 上下文窗口（输入能用的 token 数）
    pub context: u32,
    /// 建议写进客户端的输出上限（已按 [`OUTPUT_WRITE_CAP`] 截断）
    pub max_output: u32,
    pub supports_images: bool,
    pub supports_reasoning: bool,
    /// 只能以思考模式运行（不能关闭思考）
    pub only_reasoning: bool,
    /// 是否认出了这个模型（规格表或网关元数据）
    pub known: bool,
    /// Anthropic Claude 模型：Claude Code 自己认识，不需要额外告诉它窗口
    pub is_claude: bool,
}

/// 网关在模型列表里给出的上限
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Listed {
    context: Option<u32>,
    output: Option<u32>,
}

fn listed_cache() -> &'static Mutex<HashMap<String, Listed>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Listed>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn positive_u32(value: Option<&Value>) -> Option<u32> {
    let number = value?.as_u64().or_else(|| {
        value?
            .as_str()
            .and_then(|text| text.trim().parse::<u64>().ok())
    })?;
    // 小于 1K 的多半是别的含义（或单位是 K），不当作上限
    (number >= 1_024).then(|| u32::try_from(number).unwrap_or(u32::MAX))
}

fn first_field(item: &Value, paths: &[&[&str]]) -> Option<u32> {
    paths.iter().find_map(|path| {
        let mut current = item;
        for key in *path {
            current = current.get(*key)?;
        }
        positive_u32(Some(current))
    })
}

fn parse_listed(item: &Value) -> Listed {
    Listed {
        context: first_field(
            item,
            &[
                &["context_length"],
                &["context_window"],
                &["max_context_length"],
                &["max_input_tokens"],
                &["max_model_len"],
                &["top_provider", "context_length"],
                &["limits", "context_window"],
            ],
        ),
        output: first_field(
            item,
            &[
                &["max_output_tokens"],
                &["max_completion_tokens"],
                &["top_provider", "max_completion_tokens"],
                &["limits", "max_output_tokens"],
            ],
        ),
    }
}

/// 拉模型列表时调用：列表项里带了上限就记下，之后写配置时优先用它。
pub fn remember_listed(id: &str, item: &Value) {
    let listed = parse_listed(item);
    if listed == Listed::default() {
        return;
    }
    if let Ok(mut cache) = listed_cache().lock() {
        cache.insert(id.trim().to_ascii_lowercase(), listed);
    }
}

fn listed_for(id: &str) -> Listed {
    listed_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(&id.trim().to_ascii_lowercase()).copied())
        .unwrap_or_default()
}

/// 规格表里的一行：上下文、官方输出上限、图片、思考、只能思考
struct Spec(u32, u32, bool, bool, bool);

/// 按模型名查规格表。返回 `None` 表示认不出。
fn spec_for(family: &str) -> Option<Spec> {
    let starts = |prefixes: &[&str]| prefixes.iter().any(|p| family.starts_with(p));
    let has = |markers: &[&str]| markers.iter().any(|m| family.contains(m));
    let vision_name = has(&["-vl", "vl-", "vision", "omni"]);

    // Anthropic：Claude 4.6 起都是 1M 上下文；更早的（含 Haiku 4.5）是 200K
    if has(&["claude"]) {
        let old = has(&[
            "claude-2",
            "claude-3",
            "claude-instant",
            "haiku-4-5",
            "haiku-4.5",
            "sonnet-4-5",
            "sonnet-4.5",
            "opus-4-5",
            "opus-4.5",
            "opus-4-1",
            "opus-4.1",
            "sonnet-4-2",
            "opus-4-2",
            "sonnet-4-0",
            "opus-4-0",
        ]) || family.ends_with("sonnet-4")
            || family.ends_with("opus-4");
        let always_thinking = has(&["opus-5-5", "opus-5.5", "fable-5-2", "fable-5.2"]);
        return Some(if old {
            Spec(200_000, 64_000, true, true, false)
        } else {
            Spec(1_000_000, 128_000, true, true, always_thinking)
        });
    }

    // OpenAI：GPT-5.4 及以后、GPT-6 全系 1.05M（输入最多 922K）
    if starts(&["gpt-6"]) || has(&["gpt-5.4", "gpt-5.5", "gpt-5.6", "gpt-5.7"]) {
        return Some(Spec(922_000, 128_000, true, true, false));
    }
    if starts(&["gpt-5"]) || starts(&["codex-"]) {
        return Some(Spec(400_000, 128_000, true, true, false));
    }
    if starts(&["gpt-4.1"]) {
        let context = if has(&["mini", "nano"]) {
            128_000
        } else {
            1_047_576
        };
        return Some(Spec(context, 32_768, true, false, false));
    }
    if starts(&["gpt-4o", "chatgpt-4o"]) {
        return Some(Spec(128_000, 16_384, true, false, false));
    }
    if starts(&["o1", "o3", "o4"]) {
        return Some(Spec(
            200_000,
            100_000,
            !starts(&["o1-mini", "o3-mini"]),
            true,
            true,
        ));
    }

    // Google Gemini：2.5 及以后 1M
    if starts(&["gemini-2.5", "gemini-3", "gemini-4"]) {
        return Some(Spec(1_048_576, 65_536, true, true, false));
    }
    if starts(&["gemini"]) {
        return Some(Spec(1_048_576, 8_192, true, false, false));
    }

    // Moonshot Kimi：K3 系列 1M（思考不能关），K2 系列 256K
    if starts(&["kimi-k3", "kimi-k4"]) {
        return Some(Spec(1_048_576, 131_072, true, true, true));
    }
    if starts(&["kimi-k2"]) {
        let images = has(&["k2.5", "k2.6", "k2.7", "k2.8"]) && !has(&["code"]);
        return Some(Spec(262_144, 32_768, images, true, false));
    }
    if starts(&["kimi", "moonshot"]) {
        return Some(Spec(128_000, 8_192, vision_name, false, false));
    }

    // DeepSeek：V4 起 1M；旧的 deepseek-chat / reasoner 为 128K
    if has(&[
        "deepseek-v4",
        "deepseek-v5",
        "deepseek-flash",
        "deepseek-pro",
    ]) {
        let images = has(&["flash"]);
        return Some(Spec(1_000_000, 384_000, images, true, false));
    }
    if has(&["deepseek"]) {
        let only = has(&["reasoner", "-r1"]);
        let reasoning = only || has(&["v3.1", "v3.2"]);
        let output = if only { 32_768 } else { 8_192 };
        return Some(Spec(128_000, output, false, reasoning, only));
    }

    // 智谱 GLM：5.2 起 1M（5.3 主模型只能思考、不收图片；Flash 收图片）
    if starts(&["glm-5.2", "glm-5.3", "glm-5.4", "glm-6"]) {
        let flash = has(&["flash"]);
        return Some(Spec(1_000_000, 131_072, flash || vision_name, true, !flash));
    }
    if starts(&["glm-4.5", "glm-4.6", "glm-4.7", "glm-5"]) {
        let vision = family.ends_with('v') || has(&["v-", "4v", "5v"]) || vision_name;
        return Some(Spec(200_000, 32_768, vision, true, false));
    }

    // 通义千问：3.8 起 1M（思考模式下输入最多 983,616）
    if starts(&["qwen3.8", "qwen3.9"]) {
        return Some(Spec(983_616, 131_072, true, true, false));
    }
    if starts(&["qwen3.5", "qwen3.6", "qwen3.7", "qwen4"]) {
        // qwen4 官方规格未公布，按 256K 保守处理
        return Some(Spec(262_144, 32_768, true, true, false));
    }
    if starts(&["qwen3", "qwq"]) {
        return Some(Spec(262_144, 32_768, vision_name, true, starts(&["qwq"])));
    }
    if starts(&["qwen"]) {
        return Some(Spec(128_000, 8_192, vision_name, false, false));
    }

    // MiniMax：M3 起 1M，M2.x 约 200K
    if starts(&["minimax-m3", "minimax-m4"]) {
        return Some(Spec(1_000_000, 65_536, true, true, false));
    }
    if starts(&["minimax-m2", "minimax-m1"]) {
        return Some(Spec(196_608, 131_072, false, true, false));
    }

    // xAI Grok：4.6 / 4.7 为 500K，更早的 Grok 4 为 256K
    if starts(&["grok-4.6", "grok-4.7", "grok-5"]) {
        return Some(Spec(500_000, 32_768, true, true, false));
    }
    if starts(&["grok-4"]) {
        return Some(Spec(256_000, 32_768, true, true, false));
    }

    // 其余国产模型：官方规格多为第三方转述，取较小的可信值
    if starts(&["doubao-seed"]) {
        return Some(Spec(262_144, 32_768, true, true, false));
    }
    if starts(&["mimo-v2.5", "mimo-v2.6", "mimo-v3"]) {
        return Some(Spec(1_048_576, 131_072, false, true, false));
    }
    if starts(&["hy4", "hunyuan"]) {
        return Some(Spec(1_000_000, 64_000, false, true, false));
    }
    if starts(&["step-5", "step-4", "step-3"]) {
        return Some(Spec(262_144, 65_536, false, true, false));
    }

    None
}

/// 某个模型的上限和能力。网关给出的数值优先，其次是规格表，最后是保守默认值。
pub fn limits_for(id: &str) -> ModelLimits {
    let lower = id.trim().to_ascii_lowercase();
    // 去掉 `vendor/` 前缀（如 `anthropic/claude-sonnet-5-5`）
    let family = lower.rsplit('/').next().unwrap_or(&lower).to_string();
    let spec = spec_for(&family);
    let listed = listed_for(id);
    let known = spec.is_some() || listed.context.is_some();
    let Spec(context, output, images, reasoning, only_reasoning) =
        spec.unwrap_or(Spec(DEFAULT_CONTEXT, DEFAULT_OUTPUT, false, false, false));
    let context = listed.context.unwrap_or(context);
    let output = listed.output.unwrap_or(output);
    ModelLimits {
        context,
        max_output: output.min(OUTPUT_WRITE_CAP).min(context),
        supports_images: images,
        supports_reasoning: reasoning,
        only_reasoning,
        known,
        is_claude: family.contains("claude"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn current_gateway_models_get_their_official_windows() {
        for (id, context) in [
            ("kimi-k3", 1_048_576),
            ("kimi-k3.1-pro", 1_048_576),
            ("kimi-k3.1-pro-highspeed", 1_048_576),
            ("kimi-k2.6", 262_144),
            ("deepseek-v4-pro", 1_000_000),
            ("deepseek-v4.1-flash-1017", 1_000_000),
            ("glm-5.3", 1_000_000),
            ("glm-5.3-flashx", 1_000_000),
            ("qwen3.8-max", 983_616),
            ("minimax-m3", 1_000_000),
            ("MiniMax-M2.7", 196_608),
            ("gpt-6.1-sol", 922_000),
            ("gpt-5.4", 922_000),
            ("gpt-5-mini", 400_000),
            ("claude-sonnet-5-5", 1_000_000),
            ("claude-haiku-4-5-20251001", 200_000),
            ("anthropic/claude-opus-4-8", 1_000_000),
            ("grok-4.7", 500_000),
            ("gemini-3-pro-preview", 1_048_576),
        ] {
            let limits = limits_for(id);
            assert!(limits.known, "{id}");
            assert_eq!(limits.context, context, "{id}");
        }
    }

    #[test]
    fn output_is_capped_for_writing_and_never_exceeds_the_window() {
        assert_eq!(limits_for("kimi-k3.1-pro").max_output, OUTPUT_WRITE_CAP);
        assert_eq!(limits_for("deepseek-chat").max_output, 8_192);
        assert_eq!(limits_for("gpt-4o").max_output, 16_384);
    }

    #[test]
    fn capabilities_follow_the_vendor_docs() {
        assert!(limits_for("kimi-k3.1-pro").only_reasoning);
        assert!(limits_for("glm-5.3").only_reasoning);
        assert!(!limits_for("glm-5.3").supports_images);
        assert!(limits_for("glm-5.3-flash").supports_images);
        assert!(!limits_for("glm-5.3-flash").only_reasoning);
        assert!(!limits_for("deepseek-v4-pro").supports_images);
        assert!(limits_for("deepseek-v4-flash").supports_images);
        assert!(limits_for("claude-opus-5-5").only_reasoning);
        assert!(limits_for("claude-sonnet-5-5").is_claude);
        assert!(!limits_for("kimi-k3").is_claude);
    }

    #[test]
    fn unknown_models_are_conservative() {
        let limits = limits_for("some-new-model");
        assert!(!limits.known);
        assert_eq!(limits.context, DEFAULT_CONTEXT);
        assert_eq!(limits.max_output, DEFAULT_OUTPUT);
        assert!(!limits.supports_images);
        assert!(!limits.supports_reasoning);
    }

    #[test]
    fn gateway_metadata_wins_over_the_name_table() {
        remember_listed(
            "Test-Listed-Model",
            &json!({"id": "test-listed-model", "context_length": 2_000_000,
                    "top_provider": {"max_completion_tokens": 40_000}}),
        );
        let limits = limits_for("test-listed-model");
        assert!(limits.known);
        assert_eq!(limits.context, 2_000_000);
        assert_eq!(limits.max_output, 40_000);

        // vLLM 的写法；太小的数值不当作上限
        remember_listed("test-vllm-model", &json!({"max_model_len": "65536"}));
        assert_eq!(limits_for("test-vllm-model").context, 65_536);
        remember_listed("test-tiny", &json!({"context_length": 128}));
        assert_eq!(limits_for("test-tiny").context, DEFAULT_CONTEXT);
    }
}
