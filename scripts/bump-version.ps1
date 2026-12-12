param(
    [string]$NewVersion,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$harnessRoot = Join-Path $repoRoot 'harness'
$desktopPkgPath = Join-Path $harnessRoot 'apps/desktop/package.json'
$rootPkgPath = Join-Path $repoRoot 'package.json'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

$desktopPkg = Get-Content -LiteralPath $desktopPkgPath -Encoding UTF8 -Raw | ConvertFrom-Json
$currentVer = $desktopPkg.version

if (-not $NewVersion) {
    if ($currentVer -match '^(\d+\.\d+\.\d+-[A-Za-z0-9.-]*?)(\d+)$') {
        $NewVersion = "$($Matches[1])$([int]$Matches[2] + 1)"
    } elseif ($currentVer -match '^(\d+)\.(\d+)\.(\d+)$') {
        $NewVersion = "$($Matches[1]).$($Matches[2]).$([int]$Matches[3] + 1)"
    } else {
        throw "Current version format not supported for auto-bump: $currentVer"
    }
}

Write-Host "Updating Bob Work version: $currentVer -> $NewVersion"

$bumpArgs = @('--dir', $harnessRoot, 'exec', 'tsx', (Join-Path $PSScriptRoot 'bump-dsh.ts'), $NewVersion)
if ($DryRun) {
    $bumpArgs += '--dry-run'
}
& pnpm @bumpArgs
if ($LASTEXITCODE -ne 0) { throw "Failed to update harness package versions" }

if ($DryRun) {
    Write-Host "DryRun: skipped lockfile update, root package.json, and README.md"
    exit 0
}

Write-Host "Updating harness/pnpm-lock.yaml..."
& pnpm --dir $harnessRoot install --lockfile-only
if ($LASTEXITCODE -ne 0) { throw "pnpm install --lockfile-only failed" }

$rootPkgContent = Get-Content -LiteralPath $rootPkgPath -Encoding UTF8 -Raw
$rootPkgContent = $rootPkgContent -replace '"version":\s*"[^"]+"', "`"version`": `"$NewVersion`""
$rootPkgContent = $rootPkgContent.TrimEnd("`r", "`n") + "`n"
[System.IO.File]::WriteAllText($rootPkgPath, $rootPkgContent, $utf8NoBom)

$readmePath = Join-Path $repoRoot 'README.md'
$releaseDate = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'China Standard Time').ToString('yyyy-MM-dd')
if (Test-Path -LiteralPath $readmePath) {
    $badgeVer = $NewVersion -replace '-', '--'
    $readmeContent = Get-Content -LiteralPath $readmePath -Encoding UTF8 -Raw
    $readmeContent = $readmeContent -replace 'desktop-v[^-]+(?:--[^-]+)*-2563eb', "desktop-v$badgeVer-2563eb"
    $readmeContent = $readmeContent -replace 'Desktop v[0-9A-Za-z.\-]+', "Desktop v$NewVersion"
    $readmeContent = $readmeContent -replace '<!--ver-->v?[^<]+<!--/ver-->', "<!--ver-->v$NewVersion<!--/ver-->"
    $readmeContent = $readmeContent -replace '<!--date-->\d{4}-\d{2}-\d{2}<!--/date-->', "<!--date-->$releaseDate<!--/date-->"
    [System.IO.File]::WriteAllText($readmePath, $readmeContent, $utf8NoBom)
}

$relNotesDir = Join-Path $repoRoot 'docs/releases'
$relNotesPath = Join-Path $relNotesDir "v$NewVersion.md"
if (-not (Test-Path -LiteralPath $relNotesPath)) {
    New-Item -ItemType Directory -Force -Path $relNotesDir | Out-Null
    $displayDate = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'China Standard Time').ToString('yyyy 年 M 月 d 日')
    $lines = @(
        "# Bob Work v$NewVersion",
        "",
        "> 📅 **发布日期**：$displayDate  ",
        "> 🏷️ **版本主题**：待补充  ",
        "> 🎯 **核心关键词**：待补充",
        "",
        "---",
        "",
        "## 🌟 更新速览",
        "",
        "- 待补充本次更新内容。",
        "",
        "---",
        "",
        "## 📥 安装包说明",
        "",
        "- **Windows 10 / 11 x64（安装版）**：``BobWork-$NewVersion-windows-x64.exe``",
        "- **Windows x64（免安装版）**：``BobWork-$NewVersion-windows-x64-standalone.zip``",
        "- **macOS Apple Silicon (ARM64)**：``BobWork-$NewVersion-macos-arm64.dmg``",
        "- **macOS Intel (x64)**：``BobWork-$NewVersion-macos-x64.dmg``",
        "- **自动更新清单与校验**：``latest.json``、``SHA256SUMS.txt``",
        ""
    )
    [System.IO.File]::WriteAllText($relNotesPath, ($lines -join "`n"), $utf8NoBom)
    Write-Host "Created release notes draft: $relNotesPath"
}

Write-Host "Version bumped to $NewVersion successfully."
