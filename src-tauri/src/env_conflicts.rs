//! 检查用户 shell 启动文件里会盖过 AI Helper 配置的环境变量（参考 cc-switch 的 env_checker）。
//!
//! 例如用户以前在 `~/.zshrc` 里 `export ANTHROPIC_BASE_URL=...`，从终端启动的 Claude Code
//! 就可能继续走旧地址，而我们这边显示「已配置好」。这里只做两件事：找出这些行，
//! 以及在用户同意后把它们注释掉（先备份，行内容不变，只在行首加 `# `）。

use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const CLAUDE_VARS: [&str; 11] = [
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "ANTHROPIC_SMALL_FAST_MODEL",
    // 让 Claude Code 去别的目录读配置，或改走云厂商通道——这里写的设置就不会被用到
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
];

/// Codex 的托管线路把地址和密钥都写在 `config.toml` 的 provider 里，`OPENAI_BASE_URL` /
/// `OPENAI_API_KEY` 只影响内置的 openai 线路，盖不过它；而且这两个变量别的工具也在用，
/// 不能替用户停掉。真正会让 Codex 读不到这份配置的只有换配置目录的 `CODEX_HOME`。
const CODEX_VARS: [&str; 1] = ["CODEX_HOME"];

const COMMENT_MARKER: &str = "# [AI Helper 已停用] ";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EnvConflict {
    pub name: String,
    /// 文件路径；为空表示只存在于当前登录环境里（无法由我们修改）
    pub file: Option<String>,
    /// 从 1 开始的行号
    pub line: Option<usize>,
}

fn variables_for(client: &str) -> &'static [&'static str] {
    match client {
        "claude" | "Claude Code" => &CLAUDE_VARS,
        "codex" | "Codex CLI" => &CODEX_VARS,
        _ => &[],
    }
}

fn shell_files(home: &Path) -> Vec<PathBuf> {
    [
        ".zshrc",
        ".zprofile",
        ".zshenv",
        ".bashrc",
        ".bash_profile",
        ".profile",
        ".config/fish/config.fish",
    ]
    .iter()
    .map(|name| home.join(name))
    .collect()
}

/// 这一行是否设置了 `name`：`export NAME=`、`NAME=`、`set -gx NAME ...`、`setenv NAME ...`
fn line_sets(line: &str, name: &str) -> bool {
    let trimmed = line.trim_start();
    if trimmed.starts_with('#') {
        return false;
    }
    let rest = trimmed
        .strip_prefix("export ")
        .map(str::trim_start)
        .unwrap_or(trimmed);
    if let Some(after) = rest.strip_prefix(name) {
        if after.starts_with('=') {
            return true;
        }
    }
    for prefix in ["set -gx ", "set -x ", "set -Ux ", "setenv "] {
        if let Some(after) = trimmed.strip_prefix(prefix) {
            let mut words = after.split_whitespace();
            if words.next() == Some(name) {
                return true;
            }
        }
    }
    false
}

fn scan_file(path: &Path, names: &[&str]) -> Vec<EnvConflict> {
    let Ok(content) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for (index, line) in content.lines().enumerate() {
        for name in names {
            if line_sets(line, name) {
                found.push(EnvConflict {
                    name: name.to_string(),
                    file: Some(path.display().to_string()),
                    line: Some(index + 1),
                });
            }
        }
    }
    found
}

fn scan(home: &Path, names: &[&str], process_env: impl Fn(&str) -> bool) -> Vec<EnvConflict> {
    let mut found: Vec<EnvConflict> = shell_files(home)
        .iter()
        .flat_map(|path| scan_file(path, names))
        .collect();
    for name in names {
        if process_env(name) && !found.iter().any(|item| item.name == *name) {
            found.push(EnvConflict {
                name: name.to_string(),
                file: None,
                line: None,
            });
        }
    }
    found
}

pub fn check_env_conflicts(client: &str) -> Result<Vec<EnvConflict>, AppError> {
    let names = variables_for(client);
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let home = dirs::home_dir().ok_or_else(|| AppError::Other("找不到用户目录".into()))?;
    Ok(scan(&home, names, |name| {
        std::env::var_os(name).is_some_and(|value| !value.is_empty())
    }))
}

/// 把检查出来的行注释掉。只处理本函数自己能再次确认的行（文件在 shell 启动文件列表里、
/// 那一行确实设置了该变量），每个文件改动前先做备份。返回实际停用的行数。
fn disable_in(home: &Path, conflicts: &[EnvConflict], names: &[&str]) -> Result<usize, AppError> {
    let allowed = shell_files(home);
    let mut changed = 0;
    for path in &allowed {
        let path_text = path.display().to_string();
        let lines: Vec<usize> = conflicts
            .iter()
            .filter(|item| item.file.as_deref() == Some(path_text.as_str()))
            .filter(|item| names.contains(&item.name.as_str()))
            .filter_map(|item| item.line)
            .collect();
        if lines.is_empty() {
            continue;
        }
        let mut count = 0;
        crate::safe_fs::update_file(path, |previous| {
            let raw = previous.ok_or_else(|| AppError::Other("文件已不存在".into()))?;
            let content = String::from_utf8(raw.to_vec())
                .map_err(|_| AppError::Other("文件不是文本，已停止修改".into()))?;
            let mut out = String::with_capacity(content.len() + 64);
            for (index, line) in content.split_inclusive('\n').enumerate() {
                let body = line.trim_end_matches(['\n', '\r']);
                if lines.contains(&(index + 1)) && names.iter().any(|name| line_sets(body, name)) {
                    out.push_str(COMMENT_MARKER);
                    count += 1;
                }
                out.push_str(line);
            }
            Ok(out.into_bytes())
        })?;
        changed += count;
    }
    Ok(changed)
}

pub fn disable_env_conflicts(client: &str, conflicts: Vec<EnvConflict>) -> Result<usize, AppError> {
    let names = variables_for(client);
    let home = dirs::home_dir().ok_or_else(|| AppError::Other("找不到用户目录".into()))?;
    disable_in(&home, &conflicts, names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_the_usual_shell_forms() {
        assert!(line_sets(
            "export ANTHROPIC_BASE_URL=https://x",
            "ANTHROPIC_BASE_URL"
        ));
        assert!(line_sets(
            "  ANTHROPIC_BASE_URL=\"https://x\"",
            "ANTHROPIC_BASE_URL"
        ));
        assert!(line_sets(
            "set -gx ANTHROPIC_API_KEY sk",
            "ANTHROPIC_API_KEY"
        ));
        assert!(!line_sets(
            "# export ANTHROPIC_BASE_URL=x",
            "ANTHROPIC_BASE_URL"
        ));
        assert!(!line_sets(
            "export ANTHROPIC_BASE_URL_OLD=x",
            "ANTHROPIC_BASE_URL"
        ));
        assert!(!line_sets("echo $ANTHROPIC_BASE_URL", "ANTHROPIC_BASE_URL"));
    }

    #[test]
    fn finds_and_disables_conflicting_lines_with_a_backup() {
        let home = tempfile::tempdir().unwrap();
        let zshrc = home.path().join(".zshrc");
        std::fs::write(
            &zshrc,
            "alias ll='ls -l'\nexport ANTHROPIC_BASE_URL=https://old.example\nexport PATH=$PATH:/x\n",
        )
        .unwrap();
        let found = scan(home.path(), &CLAUDE_VARS, |name| {
            name == "ANTHROPIC_API_KEY"
        });
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].line, Some(2));
        assert_eq!(found[1].file, None);

        let changed = disable_in(home.path(), &found, &CLAUDE_VARS).unwrap();
        assert_eq!(changed, 1);
        let after = std::fs::read_to_string(&zshrc).unwrap();
        assert_eq!(
            after,
            "alias ll='ls -l'\n# [AI Helper 已停用] export ANTHROPIC_BASE_URL=https://old.example\nexport PATH=$PATH:/x\n"
        );
        assert!(scan(home.path(), &CLAUDE_VARS, |_| false).is_empty());
    }

    #[test]
    fn codex_only_flags_the_config_directory_override() {
        let home = tempfile::tempdir().unwrap();
        std::fs::write(
            home.path().join(".zprofile"),
            "export OPENAI_API_KEY=sk-other-tool\nexport CODEX_HOME=$HOME/work/codex\n",
        )
        .unwrap();
        let found = scan(home.path(), variables_for("codex"), |_| false);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "CODEX_HOME");
        assert_eq!(found[0].line, Some(2));
        assert!(variables_for("claude").contains(&"CLAUDE_CONFIG_DIR"));
        assert!(variables_for("workbuddy").is_empty());
    }

    #[test]
    fn never_touches_files_outside_the_shell_startup_list() {
        let home = tempfile::tempdir().unwrap();
        let other = home.path().join("notes.sh");
        std::fs::write(&other, "export ANTHROPIC_BASE_URL=x\n").unwrap();
        let forged = vec![EnvConflict {
            name: "ANTHROPIC_BASE_URL".into(),
            file: Some(other.display().to_string()),
            line: Some(1),
        }];
        assert_eq!(disable_in(home.path(), &forged, &CLAUDE_VARS).unwrap(), 0);
        assert_eq!(
            std::fs::read_to_string(&other).unwrap(),
            "export ANTHROPIC_BASE_URL=x\n"
        );
    }
}
