//! 技能广场：把随应用内置的 Skill 一键放进各个 Agent 的技能目录。
//!
//! 一个 Skill 就是「一个文件夹 + `SKILL.md`」。Codex / ChatGPT、WorkBuddy、DeepSeek Harness
//! 都已在真机上确认：文件夹放进各自的 `skills/` 目录就会被识别，不需要改任何配置文件
//! （Claude Code 用的是同一套约定的 `~/.claude/skills`）。
//!
//! 归属规则和配置写入模块一致——不是我们放的就不碰：
//! - 我们装的文件夹里带一个 [`MARKER_FILE`]，记着技能 id、版本和 `SKILL.md` 的哈希；
//! - 同名文件夹没有这个标记：是用户自己的，安装、移除都拒绝；
//! - 有标记但内容被改过（哈希对不上，或多了别的文件）：不覆盖；移除时整份挪到
//!   `~/.bob-work/skill-backups` 留底。

use crate::error::AppError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

const MARKER_FILE: &str = ".aihelper-skill.json";
const SKILL_FILE: &str = "SKILL.md";

/// 同一时间只做一件安装 / 移除，避免两次点击互相踩临时目录。
static OPERATION: Mutex<()> = Mutex::new(());

struct BundledSkill {
    /// 也是文件夹名和 `SKILL.md` 里的 `name`
    id: &'static str,
    title: &'static str,
    summary: &'static str,
    category: &'static str,
    /// 卡片上的小标签，两三个即可
    tags: &'static [&'static str],
    /// 内容每改一次加一，已安装的旧版本据此显示「可更新」
    version: u32,
    content: &'static str,
}

const CATALOG: [BundledSkill; 4] = [
    BundledSkill {
        id: "bob-weekly-report",
        title: "周报 / 日报整理",
        summary: "把零散的工作记录整理成一份条理清楚的周报或日报。",
        category: "办公",
        tags: &["周报", "日报", "工作汇报"],
        version: 1,
        content: include_str!("../skills/bob-weekly-report/SKILL.md"),
    },
    BundledSkill {
        id: "bob-meeting-minutes",
        title: "会议纪要",
        summary: "把会议记录提炼成结论、待办事项和未决问题。",
        category: "办公",
        tags: &["会议", "待办整理", "要点提炼"],
        version: 1,
        content: include_str!("../skills/bob-meeting-minutes/SKILL.md"),
    },
    BundledSkill {
        id: "bob-code-review",
        title: "代码审查",
        summary: "按固定清单检查代码改动，按严重程度列出问题。",
        category: "编程",
        tags: &["代码质量", "提交前检查", "排查隐患"],
        version: 1,
        content: include_str!("../skills/bob-code-review/SKILL.md"),
    },
    BundledSkill {
        id: "bob-commit-message",
        title: "提交说明",
        summary: "根据当前改动写出规范的 Git 提交说明。",
        category: "编程",
        tags: &["Git", "提交规范", "写说明"],
        version: 1,
        content: include_str!("../skills/bob-commit-message/SKILL.md"),
    },
];

/// (id, 展示名, 「恢复为官方」里用的客户端名)
const CLIENTS: [(&str, &str, &str); 5] = [
    // Bob Work 自带的智能体：技能装进它自己的数据目录，和 ~/.dsh 无关。
    ("bobwork", "Bob Work", "Bob Work"),
    ("workbuddy", "WorkBuddy", "WorkBuddy"),
    ("codex", "Codex / ChatGPT", "Codex / ChatGPT"),
    ("claude", "Claude Code", "Claude Code"),
    ("dsh", "DeepSeek Harness", crate::deepseek_harness::CLIENT),
];

/// 各客户端的配置根目录（技能放在它下面的 `skills/`），以及被改过的技能的留底位置。
struct Roots {
    clients: Vec<(&'static str, PathBuf)>,
    backups: PathBuf,
}

impl Roots {
    fn home_of(&self, client: &str) -> Option<&Path> {
        self.clients
            .iter()
            .find(|(id, _)| *id == client)
            .map(|(_, path)| path.as_path())
    }
}

fn real_roots() -> Result<Roots, AppError> {
    let home =
        dirs::home_dir().ok_or_else(|| AppError::ConfigNotFound("无法获取用户主目录".into()))?;
    // Bob Work 的技能目录总是可用：没有就建出来。
    let bob_work = home.join(".bob-work").join("agent").join("dsh-home");
    std::fs::create_dir_all(&bob_work)?;
    Ok(Roots {
        clients: vec![
            ("bobwork", bob_work),
            ("workbuddy", home.join(".workbuddy")),
            ("codex", home.join(".codex")),
            ("claude", home.join(".claude")),
            ("dsh", crate::deepseek_harness::dsh_home()?),
        ],
        backups: home.join(".bob-work").join("skill-backups"),
    })
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Marker {
    id: String,
    version: u32,
    sha256: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SkillClient {
    pub id: String,
    pub name: String,
    /// 这台电脑上有没有这个软件的配置目录
    pub available: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SkillInfo {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub category: String,
    pub tags: Vec<String>,
    pub version: u32,
    /// `SKILL.md` 全文，供界面预览
    pub content: String,
    /// 客户端 id → `unavailable` / `not_installed` / `installed` / `outdated` / `modified` / `conflict`
    pub targets: BTreeMap<String, String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SkillCatalog {
    pub clients: Vec<SkillClient>,
    pub skills: Vec<SkillInfo>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SkillActionResult {
    pub client: String,
    pub client_name: String,
    pub ok: bool,
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Status {
    Unavailable,
    NotInstalled,
    Installed,
    Outdated,
    Modified,
    Conflict,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Status::Unavailable => "unavailable",
            Status::NotInstalled => "not_installed",
            Status::Installed => "installed",
            Status::Outdated => "outdated",
            Status::Modified => "modified",
            Status::Conflict => "conflict",
        }
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn read_marker(dir: &Path) -> Option<Marker> {
    serde_json::from_slice(&fs::read(dir.join(MARKER_FILE)).ok()?).ok()
}

/// 文件夹里除了 `SKILL.md` 和标记之外还有别的东西——用户往里加过文件。
fn has_extra_entries(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return true;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name();
        // 访达 / 资源管理器自己放进来的文件不算用户的改动
        ![
            SKILL_FILE,
            MARKER_FILE,
            ".DS_Store",
            "Thumbs.db",
            "desktop.ini",
        ]
        .iter()
        .any(|known| name == *known)
    })
}

/// 带标记的文件夹是否还是我们写入时的样子。
fn untouched(dir: &Path, marker: &Marker) -> bool {
    let current = fs::read(dir.join(SKILL_FILE))
        .ok()
        .map(|raw| sha256_hex(&raw));
    current.as_deref() == Some(marker.sha256.as_str()) && !has_extra_entries(dir)
}

fn status_of(skill: &BundledSkill, client_home: &Path) -> Status {
    if !client_home.is_dir() {
        return Status::Unavailable;
    }
    let dir = client_home.join("skills").join(skill.id);
    // `symlink_metadata`：指向别处的链接不是我们放的，按「用户自己的」处理
    let Ok(meta) = fs::symlink_metadata(&dir) else {
        return Status::NotInstalled;
    };
    if !meta.is_dir() {
        return Status::Conflict;
    }
    let Some(marker) = read_marker(&dir).filter(|marker| marker.id == skill.id) else {
        return Status::Conflict;
    };
    if !untouched(&dir, &marker) {
        Status::Modified
    } else if marker.version < skill.version {
        Status::Outdated
    } else {
        Status::Installed
    }
}

/// 先在同目录下的临时文件夹里写好，再整体改名到位：客户端要么看不到这个技能，
/// 要么看到完整的一份，不会读到写了一半的 `SKILL.md`。
fn write_skill(skill: &BundledSkill, client_home: &Path) -> Result<(), AppError> {
    let root = client_home.join("skills");
    fs::create_dir_all(&root)?;
    let target = root.join(skill.id);
    let pid = std::process::id();
    let staging = root.join(format!(".{}.aihelper-tmp-{pid}", skill.id));
    let retired = root.join(format!(".{}.aihelper-old-{pid}", skill.id));
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&retired);

    let outcome = (|| -> Result<(), AppError> {
        fs::create_dir(&staging)?;
        let marker = Marker {
            id: skill.id.into(),
            version: skill.version,
            sha256: sha256_hex(skill.content.as_bytes()),
        };
        fs::write(
            staging.join(MARKER_FILE),
            serde_json::to_vec_pretty(&marker)?,
        )?;
        fs::write(staging.join(SKILL_FILE), skill.content)?;
        let replacing = fs::symlink_metadata(&target).is_ok();
        if replacing {
            fs::rename(&target, &retired)?;
        }
        if let Err(error) = fs::rename(&staging, &target) {
            if replacing {
                let _ = fs::rename(&retired, &target);
            }
            return Err(error.into());
        }
        if replacing {
            let _ = fs::remove_dir_all(&retired);
        }
        Ok(())
    })();
    if outcome.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    outcome
}

fn install_one(skill: &BundledSkill, client_home: &Path) -> Result<String, AppError> {
    match status_of(skill, client_home) {
        Status::Unavailable => Err(AppError::Other("这台电脑上没有找到这个软件".into())),
        Status::Conflict => Err(AppError::Other(
            "已有一个同名技能，不是由 AI Helper 添加的，已保留不动".into(),
        )),
        Status::Modified => Err(AppError::Other(
            "你修改过这个技能，已保留你的版本；想换回原版请先移除再添加".into(),
        )),
        Status::Installed => Ok("已经是最新的".into()),
        Status::Outdated => write_skill(skill, client_home).map(|()| "已更新".into()),
        Status::NotInstalled => write_skill(skill, client_home).map(|()| "已添加".into()),
    }
}

/// 把被改过的技能整份挪到留底目录，返回留底位置。
fn move_to_backup(dir: &Path, backups: &Path, client: &str, id: &str) -> Result<PathBuf, AppError> {
    let folder = backups.join(client);
    fs::create_dir_all(&folder)?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let mut destination = folder.join(format!("{id}-{stamp}"));
    let mut attempt = 1;
    while fs::symlink_metadata(&destination).is_ok() {
        attempt += 1;
        destination = folder.join(format!("{id}-{stamp}-{attempt}"));
    }
    fs::rename(dir, &destination).map_err(|error| {
        AppError::Other(format!(
            "这个技能被修改过，备份到 {} 失败（{error}），已保留不动",
            folder.display()
        ))
    })?;
    Ok(destination)
}

fn uninstall_one(
    skill: &BundledSkill,
    client: &str,
    client_home: &Path,
    backups: &Path,
) -> Result<String, AppError> {
    let dir = client_home.join("skills").join(skill.id);
    match status_of(skill, client_home) {
        Status::Unavailable | Status::NotInstalled => Ok("本来就没有添加".into()),
        Status::Conflict => Err(AppError::Other(
            "这个同名技能不是由 AI Helper 添加的，已保留不动".into(),
        )),
        Status::Installed | Status::Outdated => {
            fs::remove_dir_all(&dir)?;
            Ok("已移除".into())
        }
        Status::Modified => {
            let kept = move_to_backup(&dir, backups, client, skill.id)?;
            Ok(format!("已移除；你修改过的版本备份在 {}", kept.display()))
        }
    }
}

fn find_skill(id: &str) -> Result<&'static BundledSkill, AppError> {
    CATALOG
        .iter()
        .find(|skill| skill.id == id)
        .ok_or_else(|| AppError::Other(format!("没有这个技能：{id}")))
}

fn client_name(id: &str) -> &'static str {
    CLIENTS
        .iter()
        .find(|(client, _, _)| *client == id)
        .map_or("", |(_, name, _)| name)
}

/// 界面没指定软件时（一键添加），取这台电脑上已有的全部软件。
fn resolve_targets(roots: &Roots, requested: &[String]) -> Result<Vec<&'static str>, AppError> {
    if requested.is_empty() {
        return Ok(CLIENTS
            .iter()
            .map(|(id, _, _)| *id)
            .filter(|id| roots.home_of(id).is_some_and(Path::is_dir))
            .collect());
    }
    requested
        .iter()
        .map(|wanted| {
            CLIENTS
                .iter()
                .map(|(id, _, _)| *id)
                .find(|id| id == wanted)
                .ok_or_else(|| AppError::Other(format!("不支持的软件：{wanted}")))
        })
        .collect()
}

fn catalog_in(roots: &Roots) -> SkillCatalog {
    let clients = CLIENTS
        .iter()
        .map(|(id, name, _)| SkillClient {
            id: (*id).into(),
            name: (*name).into(),
            available: roots.home_of(id).is_some_and(Path::is_dir),
        })
        .collect();
    let skills = CATALOG
        .iter()
        .map(|skill| SkillInfo {
            id: skill.id.into(),
            title: skill.title.into(),
            summary: skill.summary.into(),
            category: skill.category.into(),
            tags: skill.tags.iter().map(|tag| (*tag).into()).collect(),
            version: skill.version,
            content: skill.content.into(),
            targets: roots
                .clients
                .iter()
                .map(|(id, home)| ((*id).to_string(), status_of(skill, home).as_str().into()))
                .collect(),
        })
        .collect();
    SkillCatalog { clients, skills }
}

fn apply_in(
    roots: &Roots,
    id: &str,
    requested: &[String],
    action: impl Fn(&BundledSkill, &str, &Path) -> Result<String, AppError>,
) -> Result<Vec<SkillActionResult>, AppError> {
    let skill = find_skill(id)?;
    let targets = resolve_targets(roots, requested)?;
    if targets.is_empty() {
        return Err(AppError::Other(
            "这台电脑上还没有找到可以添加技能的软件".into(),
        ));
    }
    let _guard = OPERATION.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(targets
        .into_iter()
        .map(|client| {
            let outcome = match roots.home_of(client) {
                Some(home) => action(skill, client, home),
                None => Err(AppError::Other("这台电脑上没有找到这个软件".into())),
            };
            SkillActionResult {
                client: client.into(),
                client_name: client_name(client).into(),
                ok: outcome.is_ok(),
                message: outcome.unwrap_or_else(|error| error.to_string()),
            }
        })
        .collect())
}

fn install_in(
    roots: &Roots,
    id: &str,
    requested: &[String],
) -> Result<Vec<SkillActionResult>, AppError> {
    apply_in(roots, id, requested, |skill, _, home| {
        install_one(skill, home)
    })
}

fn uninstall_in(
    roots: &Roots,
    id: &str,
    requested: &[String],
) -> Result<Vec<SkillActionResult>, AppError> {
    apply_in(roots, id, requested, |skill, client, home| {
        uninstall_one(skill, client, home, &roots.backups)
    })
}

/// 「恢复为官方」用：移除某个客户端里所有由我们添加、且没被改过的技能。
/// 按标记扫描而不是按当前目录表，这样旧版本装过、现在已下架的技能也能清掉。
/// 返回被保留下来的（用户改过的）技能文件夹名。
fn remove_owned_in(client_home: &Path) -> Result<Vec<String>, AppError> {
    let root = client_home.join("skills");
    let Ok(entries) = fs::read_dir(&root) else {
        return Ok(Vec::new());
    };
    let _guard = OPERATION.lock().unwrap_or_else(PoisonError::into_inner);
    let mut kept = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        let is_real_dir = fs::symlink_metadata(&dir).is_ok_and(|meta| meta.is_dir());
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(marker) = read_marker(&dir).filter(|marker| is_real_dir && marker.id == name)
        else {
            continue;
        };
        if untouched(&dir, &marker) {
            fs::remove_dir_all(&dir)?;
        } else {
            kept.push(name);
        }
    }
    Ok(kept)
}

pub fn list_skill_catalog() -> Result<SkillCatalog, AppError> {
    Ok(catalog_in(&real_roots()?))
}

pub fn install_skill(id: &str, clients: &[String]) -> Result<Vec<SkillActionResult>, AppError> {
    install_in(&real_roots()?, id, clients)
}

pub fn uninstall_skill(id: &str, clients: &[String]) -> Result<Vec<SkillActionResult>, AppError> {
    uninstall_in(&real_roots()?, id, clients)
}

/// `reset_client` 是 `reset::CLIENTS` 里的名字；不支持技能的客户端直接返回空。
#[cfg_attr(test, allow(dead_code))]
pub fn remove_owned_for_reset(reset_client: &str) -> Result<Vec<String>, AppError> {
    let Some((id, _, _)) = CLIENTS.iter().find(|(_, _, name)| *name == reset_client) else {
        return Ok(Vec::new());
    };
    match real_roots()?.home_of(id) {
        Some(home) => remove_owned_in(home),
        None => Ok(Vec::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 只建出 `present` 里的客户端目录，其余视为没安装。
    fn roots(base: &Path, present: &[&str]) -> Roots {
        let clients: Vec<(&'static str, PathBuf)> = CLIENTS
            .iter()
            .map(|(id, _, _)| (*id, base.join(format!(".{id}"))))
            .collect();
        for (id, path) in &clients {
            if present.contains(id) {
                fs::create_dir_all(path).unwrap();
            }
        }
        Roots {
            clients,
            backups: base.join(".bob-work/skill-backups"),
        }
    }

    fn skill_dir(roots: &Roots, client: &str, id: &str) -> PathBuf {
        roots.home_of(client).unwrap().join("skills").join(id)
    }

    fn status(roots: &Roots, client: &str, id: &str) -> String {
        catalog_in(roots)
            .skills
            .into_iter()
            .find(|skill| skill.id == id)
            .unwrap()
            .targets[client]
            .clone()
    }

    const ID: &str = "bob-weekly-report";

    #[test]
    fn bundled_skills_have_matching_frontmatter() {
        let mut seen = std::collections::HashSet::new();
        for skill in &CATALOG {
            assert!(seen.insert(skill.id), "duplicate id {}", skill.id);
            let rest = skill
                .content
                .strip_prefix("---\n")
                .unwrap_or_else(|| panic!("{} has no frontmatter", skill.id));
            let (front, body) = rest
                .split_once("\n---\n")
                .unwrap_or_else(|| panic!("{} frontmatter is not closed", skill.id));
            let field = |key: &str| {
                front
                    .lines()
                    .find_map(|line| line.strip_prefix(&format!("{key}: ")))
                    .map(str::trim)
            };
            // Codex 的校验只接受已知字段；这里只用 name 和 description
            assert_eq!(front.lines().count(), 2, "{}", skill.id);
            assert_eq!(field("name"), Some(skill.id));
            assert!(field("description").is_some_and(|text| text.chars().count() >= 20));
            assert!(!body.trim().is_empty());
            // 文件夹名会拼进路径，只允许安全字符
            assert!(skill
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
        }
    }

    #[test]
    fn one_click_installs_into_every_present_client_only() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["workbuddy", "codex"]);

        let results = install_in(&roots, ID, &[]).unwrap();

        let clients: Vec<&str> = results.iter().map(|r| r.client.as_str()).collect();
        assert_eq!(clients, ["workbuddy", "codex"]);
        assert!(results.iter().all(|r| r.ok && r.message == "已添加"));
        for client in ["workbuddy", "codex"] {
            let dir = skill_dir(&roots, client, ID);
            assert_eq!(
                fs::read_to_string(dir.join(SKILL_FILE)).unwrap(),
                find_skill(ID).unwrap().content
            );
            assert_eq!(status(&roots, client, ID), "installed");
        }
        // 没装的软件不会被凭空建出目录
        assert!(!roots.home_of("claude").unwrap().exists());
        assert_eq!(status(&roots, "claude", ID), "unavailable");
        // 临时目录不留痕迹
        let leftovers: Vec<_> = fs::read_dir(roots.home_of("codex").unwrap().join("skills"))
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name())
            .collect();
        assert_eq!(leftovers, [std::ffi::OsString::from(ID)]);
    }

    #[test]
    fn installs_only_into_the_chosen_clients() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["workbuddy", "codex", "dsh"]);

        let results = install_in(&roots, ID, &["dsh".into()]).unwrap();

        assert_eq!(results.len(), 1);
        assert_eq!(status(&roots, "dsh", ID), "installed");
        assert_eq!(status(&roots, "codex", ID), "not_installed");
        assert_eq!(status(&roots, "workbuddy", ID), "not_installed");
    }

    #[test]
    fn rejects_unknown_skill_client_and_missing_software() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex"]);

        assert!(install_in(&roots, "../evil", &[]).is_err());
        assert!(install_in(&roots, ID, &["../evil".into()]).is_err());
        let results = install_in(&roots, ID, &["claude".into()]).unwrap();
        assert!(!results[0].ok);
        assert!(!roots.home_of("claude").unwrap().exists());

        let empty = tempfile::tempdir().unwrap();
        assert!(install_in(&self::roots(empty.path(), &[]), ID, &[]).is_err());
    }

    #[test]
    fn a_same_named_skill_of_the_users_is_never_touched() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex"]);
        let dir = skill_dir(&roots, "codex", ID);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(SKILL_FILE), "mine").unwrap();

        assert_eq!(status(&roots, "codex", ID), "conflict");
        assert!(!install_in(&roots, ID, &[]).unwrap()[0].ok);
        assert!(!uninstall_in(&roots, ID, &[]).unwrap()[0].ok);
        assert!(remove_owned_in(roots.home_of("codex").unwrap())
            .unwrap()
            .is_empty());
        assert_eq!(fs::read_to_string(dir.join(SKILL_FILE)).unwrap(), "mine");
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_skill_is_treated_as_the_users() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex"]);
        install_in(&roots, ID, &[]).unwrap();
        let dir = skill_dir(&roots, "codex", ID);
        let elsewhere = base.path().join("elsewhere");
        fs::rename(&dir, &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();

        assert_eq!(status(&roots, "codex", ID), "conflict");
        assert!(!uninstall_in(&roots, ID, &[]).unwrap()[0].ok);
        assert!(elsewhere.join(SKILL_FILE).exists());
    }

    #[test]
    fn an_older_version_is_updated_in_place() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex"]);
        let dir = skill_dir(&roots, "codex", ID);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(SKILL_FILE), "old text").unwrap();
        let marker = Marker {
            id: ID.into(),
            version: 0,
            sha256: sha256_hex(b"old text"),
        };
        fs::write(dir.join(MARKER_FILE), serde_json::to_vec(&marker).unwrap()).unwrap();

        assert_eq!(status(&roots, "codex", ID), "outdated");
        let results = install_in(&roots, ID, &[]).unwrap();

        assert_eq!(results[0].message, "已更新");
        assert_eq!(status(&roots, "codex", ID), "installed");
        assert_eq!(
            fs::read_to_string(dir.join(SKILL_FILE)).unwrap(),
            find_skill(ID).unwrap().content
        );
    }

    #[test]
    fn an_edited_skill_is_kept_on_install_and_backed_up_on_removal() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex"]);
        install_in(&roots, ID, &[]).unwrap();
        let dir = skill_dir(&roots, "codex", ID);
        fs::write(dir.join(SKILL_FILE), "my edits").unwrap();

        assert_eq!(status(&roots, "codex", ID), "modified");
        assert!(!install_in(&roots, ID, &[]).unwrap()[0].ok);
        assert_eq!(
            fs::read_to_string(dir.join(SKILL_FILE)).unwrap(),
            "my edits"
        );
        // 恢复为官方也不删用户改过的内容
        assert_eq!(
            remove_owned_in(roots.home_of("codex").unwrap()).unwrap(),
            [ID]
        );
        assert!(dir.exists());

        let results = uninstall_in(&roots, ID, &[]).unwrap();

        assert!(results[0].ok);
        assert!(!dir.exists());
        let backups: Vec<_> = fs::read_dir(roots.backups.join("codex"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            fs::read_to_string(backups[0].path().join(SKILL_FILE)).unwrap(),
            "my edits"
        );
        assert_eq!(status(&roots, "codex", ID), "not_installed");
    }

    #[test]
    fn an_added_file_counts_as_an_edit() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex"]);
        install_in(&roots, ID, &[]).unwrap();
        fs::write(skill_dir(&roots, "codex", ID).join("notes.txt"), "x").unwrap();

        assert_eq!(status(&roots, "codex", ID), "modified");
    }

    #[test]
    fn removal_and_reset_delete_only_our_untouched_skills() {
        let base = tempfile::tempdir().unwrap();
        let roots = roots(base.path(), &["codex", "workbuddy"]);
        install_in(&roots, ID, &[]).unwrap();
        install_in(&roots, "bob-code-review", &[]).unwrap();
        let home = roots.home_of("codex").unwrap();
        let theirs = home.join("skills/their-skill");
        fs::create_dir_all(&theirs).unwrap();
        fs::write(theirs.join(SKILL_FILE), "theirs").unwrap();

        let results = uninstall_in(&roots, ID, &["codex".into()]).unwrap();
        assert_eq!(results[0].message, "已移除");
        assert_eq!(status(&roots, "codex", ID), "not_installed");
        assert_eq!(status(&roots, "workbuddy", ID), "installed");

        assert!(remove_owned_in(home).unwrap().is_empty());
        assert_eq!(status(&roots, "codex", "bob-code-review"), "not_installed");
        assert!(theirs.join(SKILL_FILE).exists());
        // 别的客户端不受影响
        assert_eq!(status(&roots, "workbuddy", "bob-code-review"), "installed");
    }
}
