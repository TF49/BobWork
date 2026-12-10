param(
    [string]$Version,
    [switch]$LocalBuild
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$harnessRoot = Join-Path $repoRoot 'harness'

Set-Location $repoRoot

$desktopRelPath = 'harness/apps/desktop/package.json'
$desktopPkg = Get-Content -LiteralPath (Join-Path $repoRoot $desktopRelPath) -Encoding UTF8 -Raw | ConvertFrom-Json
$currentVer = $desktopPkg.version

$headVer = $null
try {
    $headJson = (& git show "HEAD:$desktopRelPath" 2>$null | Out-String)
    if ($LASTEXITCODE -eq 0 -and $headJson.Trim()) {
        $headVer = ($headJson | ConvertFrom-Json).version
    }
} catch {
    $headVer = $null
}

$alreadyBumped = ($headVer -ne $null) -and ($currentVer -ne $headVer) -and (-not $Version)

if ($alreadyBumped) {
    Write-Host ""
    Write-Host "==== Step 1: version already bumped ($headVer -> $currentVer), skipping auto-bump ====" -ForegroundColor Yellow
} else {
    Write-Host ""
    Write-Host "==== Step 1: bump version ====" -ForegroundColor Cyan
    if ($Version) {
        & (Join-Path $PSScriptRoot 'bump-version.ps1') -NewVersion $Version
    } else {
        & (Join-Path $PSScriptRoot 'bump-version.ps1')
    }
    if ($LASTEXITCODE -ne 0) { throw "bump-version.ps1 failed" }
}

$desktopPkg = Get-Content -LiteralPath (Join-Path $repoRoot $desktopRelPath) -Encoding UTF8 -Raw | ConvertFrom-Json
$newVersion = $desktopPkg.version
$tag = "v$newVersion"

Write-Host ""
Write-Host "==== Step 2: preflight check ====" -ForegroundColor Cyan
& pnpm --dir $harnessRoot --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned -- --check
if ($LASTEXITCODE -ne 0) { throw "Packaging preflight check failed" }

if ($LocalBuild) {
    Write-Host ""
    Write-Host "==== Step 2b: local Windows x64 build ====" -ForegroundColor Cyan
    & (Join-Path $PSScriptRoot 'build-windows.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build-windows.ps1 failed" }
}

Write-Host ""
Write-Host "==== Step 3: git commit ====" -ForegroundColor Cyan
& git add -A
& git status --short
& git commit -m "release: $tag"
if ($LASTEXITCODE -ne 0) { throw "git commit failed" }

Write-Host ""
Write-Host "==== Step 4: git tag & push ====" -ForegroundColor Cyan
$headSha = (& git rev-parse HEAD).Trim()
$tagExists = (& git tag --list $tag | Out-String).Trim()
if ($tagExists) {
    $existingTagSha = (& git rev-list -n 1 $tag | Out-String).Trim()
    if ($existingTagSha -ne $headSha) {
        throw "Tag $tag already exists on $existingTagSha (expected $headSha). Bump to a new version before releasing."
    }
    Write-Host "Tag $tag already points to HEAD ($headSha)" -ForegroundColor DarkGray
} else {
    & git tag $tag
    if ($LASTEXITCODE -ne 0) { throw "git tag $tag failed" }
}

$branch = (& git rev-parse --abbrev-ref HEAD).Trim()
& git push origin $branch $tag
if ($LASTEXITCODE -ne 0) { throw "git push failed" }

Write-Host ""
Write-Host "Done! $tag pushed to GitHub." -ForegroundColor Green
Write-Host "GitHub Actions (Build Bob Work Desktop (Windows & macOS)) will build and publish BobWork-$newVersion-win-x64.exe, BobWork-$newVersion-mac-arm64.dmg, and BobWork-$newVersion-mac-x64.dmg automatically." -ForegroundColor Green
