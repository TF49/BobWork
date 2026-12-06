// Bob Work 暂未启用自更新（见 lib.rs 的 check_for_updates），这里的代码先保留。
#![allow(dead_code)]
use crate::update_trust;
use crate::updater::{create_client, UpdateDownloadEvent, UpdateInfo};
use serde::Deserialize;
use std::{path::Path, time::Duration};
use tauri_plugin_updater::UpdaterExt;

const RELEASES: &str = "https://github.com/d100000/AI-Helper/releases";
const RELEASES_API: &str = "https://api.github.com/repos/d100000/AI-Helper/releases";
const PUBLIC_KEY: &str = include_str!("../macos-updater.pub");

static INSTALL_PENDING: tokio::sync::Mutex<bool> = tokio::sync::Mutex::const_new(false);

type Build = ((u64, u64, u64), u64);

fn parse_tag(tag: &str) -> Option<Build> {
    let (version, revision) = tag.strip_prefix('v')?.split_once("-macos.")?;
    fn number(component: &str) -> Option<u64> {
        if !component.bytes().all(|b| b.is_ascii_digit())
            || (component.starts_with('0') && component.len() > 1)
        {
            return None;
        }
        component.parse().ok()
    }
    let mut parts = version.split('.');
    let base = (
        number(parts.next()?)?,
        number(parts.next()?)?,
        number(parts.next()?)?,
    );
    parts.next().is_none().then_some((base, number(revision)?))
}

fn current_tag() -> &'static str {
    // The release packager verifies this exact delimited marker in the final
    // executable. Keep it intact even when the linker optimizes string slices.
    std::hint::black_box(env!("AI_HELPER_FORK_BUILD"))
        .strip_prefix("AI_HELPER_FORK_BUILD[")
        .and_then(|tag| tag.strip_suffix(']'))
        .expect("build.rs generates the embedded release tag")
}

fn asset_arch(platform: &str) -> Result<&'static str, String> {
    match platform {
        "darwin-aarch64" => Ok("aarch64"),
        "darwin-x86_64" => Ok("x64"),
        _ => Err("此架构暂不支持 macOS 更新".into()),
    }
}

fn installed_bundle(executable: &Path) -> bool {
    let Some(macos) = executable.parent() else {
        return false;
    };
    let Some(contents) = macos.parent() else {
        return false;
    };
    macos.ends_with("MacOS")
        && contents.ends_with("Contents")
        && contents
            .parent()
            .and_then(Path::extension)
            .is_some_and(|ext| ext == "app")
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    published_at: Option<String>,
    assets: Vec<Asset>,
}

impl Release {
    fn has(&self, name: &str) -> bool {
        self.assets
            .iter()
            .any(|asset| asset.state == "uploaded" && asset.name == name)
    }

    fn archive_name(&self, arch: &str) -> String {
        format!("AI-Helper-{}-macOS-{arch}.app.tar.gz", self.tag_name)
    }

    fn asset_url(&self, name: &str) -> String {
        format!("{RELEASES}/download/{}/{name}", self.tag_name)
    }

    fn has_updater(&self, arch: &str) -> bool {
        self.has("latest.json") && self.has("latest.json.sig") && self.has(&self.archive_name(arch))
    }

    fn has_dmg(&self, arch: &str) -> bool {
        self.has("SHA256SUMS.txt")
            && self.has(&format!("AI-Helper-{}-macOS-{arch}.dmg", self.tag_name))
    }
}

fn newest(releases: impl IntoIterator<Item = Release>, arch: &str) -> Option<(Build, Release)> {
    releases
        .into_iter()
        .filter(|release| !release.draft && !release.prerelease)
        .filter_map(|release| Some((parse_tag(&release.tag_name)?, release)))
        .filter(|(_, release)| release.has_dmg(arch) || release.has_updater(arch))
        .max_by_key(|(version, _)| *version)
}

async fn latest_release(client: &reqwest::Client, arch: &str) -> Result<Option<Release>, String> {
    let mut best = None;
    for page in 1u32.. {
        let response = client
            .get(RELEASES_API)
            .query(&[("per_page", 100), ("page", page)])
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| format!("无法从 GitHub 获取 macOS 版本：{e}"))?;
        let has_next = response
            .headers()
            .get(reqwest::header::LINK)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|link| link.contains("rel=\"next\""));
        let releases: Vec<Release> = response
            .json()
            .await
            .map_err(|e| format!("无法读取 GitHub 发行列表：{e}"))?;
        if let Some(candidate) = newest(releases, arch) {
            if best
                .as_ref()
                .is_none_or(|(version, _)| candidate.0 > *version)
            {
                best = Some(candidate);
            }
        }
        if !has_next {
            break;
        }
    }
    Ok(best.map(|(_, release)| release))
}

async fn read_metadata(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("无法下载 macOS 更新清单或签名：{e}"))?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err("macOS 更新清单或签名过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

struct VerifiedArtifact {
    manifest_url: String,
    url: String,
    signature: String,
}

async fn verified_artifact(
    client: &reqwest::Client,
    release: &Release,
    platform: &str,
) -> Result<VerifiedArtifact, String> {
    let manifest_url = release.asset_url("latest.json");
    let signature_url = release.asset_url("latest.json.sig");
    let (bytes, detached) = tokio::try_join!(
        read_metadata(client, &manifest_url),
        read_metadata(client, &signature_url)
    )?;
    let artifact_url = release.asset_url(&release.archive_name(asset_arch(platform)?));
    verify_manifest(
        &bytes,
        &detached,
        PUBLIC_KEY,
        &release.tag_name[1..],
        platform,
        manifest_url,
        artifact_url,
    )
}

fn verify_manifest(
    bytes: &[u8],
    detached: &[u8],
    public_key: &str,
    version: &str,
    platform: &str,
    manifest_url: String,
    url: String,
) -> Result<VerifiedArtifact, String> {
    let detached = std::str::from_utf8(detached).map_err(|e| e.to_string())?;
    update_trust::verify_minisign(bytes, detached, public_key.trim())
        .map_err(|e| format!("macOS 更新清单签名验证失败：{e}"))?;
    let manifest: tauri_plugin_updater::RemoteRelease =
        serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let tauri_plugin_updater::RemoteReleaseInner::Static { mut platforms } = manifest.data else {
        return Err("macOS 更新清单缺少架构信息".into());
    };
    let artifact = platforms
        .remove(platform)
        .ok_or("macOS 更新清单缺少当前架构")?;
    if manifest.version.to_string() != version || artifact.url.as_str() != url {
        return Err("macOS 更新清单与发行标签、架构或下载地址不匹配".into());
    }
    let signature = artifact.signature;
    if signature.trim().is_empty() {
        return Err("macOS 更新包缺少签名".into());
    }
    Ok(VerifiedArtifact {
        manifest_url,
        url,
        signature,
    })
}

async fn resolve() -> Result<(UpdateInfo, Option<VerifiedArtifact>), String> {
    let platform = update_trust::current_platform_key();
    let arch = asset_arch(platform)?;
    let current = current_tag();
    let client = create_client(Duration::from_secs(15))?;
    let mut info = UpdateInfo {
        current_version: current[1..].into(),
        latest_version: current[1..].into(),
        has_update: false,
        download_url: RELEASES.into(),
        release_notes: String::new(),
        published_at: String::new(),
        source: Some("macos_github".into()),
        proxy_url: None,
        candidate_mirrors: Vec::new(),
        manifest_verified: false,
    };
    let Some(release) = latest_release(&client, arch).await? else {
        info.source = Some("macos_no_package".into());
        return Ok((info, None));
    };
    if parse_tag(&release.tag_name) <= parse_tag(current) {
        return Ok((info, None));
    }
    let bundled = std::env::current_exe().is_ok_and(|exe| installed_bundle(&exe));
    let artifact = if release.has_updater(arch) && bundled {
        Some(verified_artifact(&client, &release, platform).await?)
    } else {
        None
    };
    info.has_update = true;
    info.latest_version = release.tag_name[1..].into();
    info.download_url = format!("{RELEASES}/tag/{}", release.tag_name);
    info.release_notes = release.body.unwrap_or_default();
    info.published_at = release.published_at.unwrap_or_default();
    info.manifest_verified = artifact.is_some();
    if artifact.is_none() {
        info.source = Some("notify_only".into());
    }
    Ok((info, artifact))
}

pub async fn check() -> Result<UpdateInfo, String> {
    resolve().await.map(|(info, _)| info)
}

pub async fn download_and_install(
    app: tauri::AppHandle,
    expected_version: String,
    on_event: tauri::ipc::Channel<UpdateDownloadEvent>,
) -> Result<(), String> {
    let mut pending = INSTALL_PENDING.try_lock().map_err(|_| "已有更新正在安装")?;
    if *pending {
        return Err("已安装更新，请重新启动应用".into());
    }
    let (info, artifact) = resolve().await?;
    let artifact = artifact
        .filter(|_| info.latest_version == expected_version)
        .ok_or("此版本没有可用的已验证更新包，请重新检查更新")?;

    let builder = app
        .updater_builder()
        .pubkey(PUBLIC_KEY.trim())
        .target(update_trust::current_platform_key());
    install_verified(builder, artifact, &expected_version, |event| {
        let _ = on_event.send(event);
    })
    .await?;
    *pending = true;
    Ok(())
}

async fn install_verified(
    builder: tauri_plugin_updater::UpdaterBuilder,
    artifact: VerifiedArtifact,
    expected_version: &str,
    mut notify: impl FnMut(UpdateDownloadEvent),
) -> Result<(), String> {
    // Tauri checks its manifest again. Bind the package it selects to the signature,
    // repository URL and version we just authenticated before downloading any bytes.
    let target_version = expected_version.to_owned();
    let updater = builder
        .endpoints(vec![artifact
            .manifest_url
            .parse()
            .map_err(|e| format!("无效的更新地址：{e}"))?])
        .map_err(|e| e.to_string())?
        .version_comparator(move |_, release| release.version.to_string() == target_version)
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let mut update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("更新清单已失效")?;
    if update.version != expected_version
        || update.download_url.as_str() != artifact.url
        || update.signature != artifact.signature
    {
        return Err("更新信息已变化，请重新检查更新".into());
    }
    update.timeout = Some(Duration::from_secs(30 * 60));
    let mut downloaded = 0;
    let bytes = update
        .download(
            |chunk, total| {
                if downloaded == 0 {
                    notify(UpdateDownloadEvent::Started {
                        content_length: total,
                        source: "GitHub · d100000/AI-Helper".into(),
                    });
                }
                downloaded += chunk as u64;
                notify(UpdateDownloadEvent::Progress {
                    chunk_length: chunk,
                    downloaded,
                    total_bytes: total.unwrap_or(0),
                });
            },
            || {},
        )
        .await
        .map_err(|e| format!("下载或验证 macOS 更新包失败：{e}"))?;
    notify(UpdateDownloadEvent::Finished);
    tokio::task::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("安装 macOS 更新失败：{e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, arch: &str) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            body: None,
            published_at: None,
            assets: [
                format!("AI-Helper-{tag}-macOS-{arch}.dmg"),
                "SHA256SUMS.txt".into(),
            ]
            .into_iter()
            .map(|name| Asset {
                name,
                state: "uploaded".into(),
            })
            .collect(),
        }
    }

    #[test]
    fn compares_fork_revisions_and_validates_the_entire_tag() {
        assert!(parse_tag("v1.0.88-macos.10") > parse_tag("v1.0.88-macos.9"));
        assert!(parse_tag("v1.0.89-macos.1") > parse_tag("v1.0.88-macos.10"));
        for invalid in [
            "v1.0.88",
            "1.0.88-macos.1",
            "v1.0-macos.1",
            "v1.0.88-macos.+2",
            "v1.0.88-macos.02",
            "v1.0.88-macos.",
            "v1.0.88-macos.1/foo",
        ] {
            assert!(parse_tag(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn selects_only_installable_releases_for_the_target_architecture() {
        let mut draft = release("v1.0.89-macos.1", "aarch64");
        draft.draft = true;
        let mut prerelease = release("v1.0.89-macos.2", "aarch64");
        prerelease.prerelease = true;
        let mut incomplete = release("v1.0.89-macos.3", "aarch64");
        incomplete.assets[0].state = "starter".into();
        let releases = [
            draft,
            prerelease,
            incomplete,
            release("v1.0.89-macos.4", "x64"),
            release("v1.0.90", "aarch64"),
            release("v1.0.88-macos.2", "aarch64"),
        ];
        let (_, matched) = newest(releases, "aarch64").unwrap();
        assert_eq!(matched.tag_name, "v1.0.88-macos.2");
        assert!(!matched.has_updater("aarch64"));
        assert!(newest([matched], "x64").is_none());
        let mut signed = release("v1.0.89-macos.1", "x64");
        signed.assets = [
            "latest.json".to_owned(),
            "latest.json.sig".to_owned(),
            signed.archive_name("x64"),
        ]
        .into_iter()
        .map(|name| Asset {
            name,
            state: "uploaded".into(),
        })
        .collect();
        assert!(signed.has_updater(asset_arch("darwin-x86_64").unwrap()));
        assert!(!signed.has_updater(asset_arch("darwin-aarch64").unwrap()));
        assert!(newest([signed], "x64").is_some());
    }

    #[test]
    fn only_installed_app_bundles_can_be_replaced() {
        assert!(installed_bundle(Path::new(
            "/tmp/AI Helper.app/Contents/MacOS/ai-helper"
        )));
        assert!(!installed_bundle(Path::new(
            "/tmp/ai-helper/target/debug/ai-helper"
        )));
        assert!(!installed_bundle(Path::new(
            "/tmp/target/Contents/MacOS/ai-helper"
        )));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore = "requires macOS and the locked pnpm Tauri CLI"]
    async fn signed_bundle_update_with_local_release() {
        use axum::{routing::get, Router};
        use std::{fs, process::Command};
        use tauri::test::{mock_builder, mock_context, noop_assets};

        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let current = base.join("Installed.app/Contents/MacOS/agent");
        let source = base.join("source/Installed.app/Contents/MacOS/agent");
        for (path, version) in [(&current, "old"), (&source, "new")] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, version).unwrap();
        }
        let archive = base.join("update.tar.gz");
        assert!(Command::new("/usr/bin/tar")
            .env("COPYFILE_DISABLE", "1")
            .args([
                "--no-mac-metadata",
                "--no-xattrs",
                "--no-acls",
                "--no-fflags"
            ])
            .arg("-czf")
            .arg(&archive)
            .arg("-C")
            .arg(base.join("source"))
            .arg("Installed.app")
            .status()
            .unwrap()
            .success());

        let cli =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/@tauri-apps/cli/tauri.js");
        let key = base.join("fixture.key");
        let signer = |args: &[&str]| {
            let result = Command::new("node")
                .arg(&cli)
                .arg("signer")
                .args(args)
                .env_remove("TAURI_PRIVATE_KEY")
                .env_remove("TAURI_SIGNING_PRIVATE_KEY")
                .env("TAURI_PRIVATE_KEY_PATH", &key)
                .env("TAURI_PRIVATE_KEY_PASSWORD", "fixture-only")
                .output()
                .unwrap();
            assert!(result.status.success(), "fixture signer failed");
        };
        signer(&[
            "generate",
            "--write-keys",
            key.to_str().unwrap(),
            "--password",
            "fixture-only",
            "--ci",
        ]);
        signer(&["sign", archive.to_str().unwrap()]);
        let key = fs::read_to_string(base.join("fixture.key.pub")).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let manifest_url = format!("{origin}/latest.json");
        let url = format!("{origin}/update.tar.gz");
        let version = "1.0.89-macos.2";
        let platform = update_trust::current_platform_key();
        let manifest = serde_json::json!({"version": version, "platforms": { (platform): {
            "url": url, "signature": fs::read_to_string(base.join("update.tar.gz.sig")).unwrap().trim(),
        }}});
        let manifest_path = base.join("latest.json");
        let bytes = serde_json::to_vec(&manifest).unwrap();
        fs::write(&manifest_path, &bytes).unwrap();
        signer(&["sign", manifest_path.to_str().unwrap()]);
        let signature = fs::read(base.join("latest.json.sig")).unwrap();
        let verified = || {
            verify_manifest(
                &bytes,
                &signature,
                &key,
                version,
                platform,
                manifest_url.clone(),
                url.clone(),
            )
            .unwrap()
        };
        assert!(verify_manifest(
            b"{}",
            &signature,
            &key,
            version,
            platform,
            manifest_url.clone(),
            url.clone()
        )
        .is_err());
        assert!(verify_manifest(
            &bytes,
            &signature,
            &key,
            "99.0.0-macos.1",
            platform,
            manifest_url.clone(),
            url.clone()
        )
        .is_err());

        let served_archive = archive.clone();
        let served_manifest = manifest_path.clone();
        let server = Router::new()
            .route(
                "/latest.json",
                get(move || async move { fs::read(&served_manifest).unwrap() }),
            )
            .route(
                "/update.tar.gz",
                get(move || async move { fs::read(&served_archive).unwrap() }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "dangerousInsecureTransportProtocol": true, "pubkey": key.trim()
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let builder = || {
            app.updater_builder()
                .target(platform)
                .no_proxy()
                .executable_path(&current)
        };
        let original = fs::read(&archive).unwrap();
        fs::write(&archive, b"incorrect signed payload").unwrap();
        assert!(install_verified(builder(), verified(), version, |_| {})
            .await
            .is_err());
        assert_eq!(fs::read_to_string(&current).unwrap(), "old");
        fs::write(&archive, &original).unwrap();
        let mut changed = manifest.clone();
        changed["platforms"][platform]["signature"] = "changed-after-verification".into();
        fs::write(&manifest_path, serde_json::to_vec(&changed).unwrap()).unwrap();
        assert!(install_verified(builder(), verified(), version, |_| {})
            .await
            .unwrap_err()
            .contains("更新信息已变化"));
        assert_eq!(fs::read_to_string(&current).unwrap(), "old");
        fs::write(&manifest_path, &bytes).unwrap();
        let mut finished = false;
        install_verified(builder(), verified(), version, |event| {
            finished |= matches!(event, UpdateDownloadEvent::Finished)
        })
        .await
        .unwrap();
        assert!(finished);
        assert_eq!(fs::read_to_string(&current).unwrap(), "new");
        server.abort();
    }
}
