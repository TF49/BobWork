param([string]$Version)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot

Set-Location $repoRoot

# ────────────────────────────────────────────────────────────────────────────
# Detect whether the user already ran `pnpm run bump` and edited release notes.
# If there are already uncommitted changes in the working tree, we assume the
# version was pre-bumped and skip the auto-bump step to avoid double-bumping.
# ────────────────────────────────────────────────────────────────────────────
$gitStatus = (git status --porcelain | Out-String).Trim()
$alreadyBumped = ($gitStatus -ne '') -and (-not $Version)

if ($alreadyBumped) {
    Write-Host ""
    Write-Host "==== Step 1: version already bumped, skipping auto-bump ====" -ForegroundColor Yellow
    Write-Host "  (Detected uncommitted changes in working tree)" -ForegroundColor DarkGray
} else {
    # Step 1: bump version
    Write-Host ""
    Write-Host "==== Step 1: bump version ====" -ForegroundColor Cyan
    if ($Version) {
        & "$PSScriptRoot/bump-version.ps1" $Version
    } else {
        & "$PSScriptRoot/bump-version.ps1"
    }
}

# Step 2: read new version
$pkg = Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$newVersion = $pkg.version
$tag = "v$newVersion"

# Ensure website files are strictly synced with $newVersion before commit
$syncScript = Join-Path $PSScriptRoot 'sync-website.js'
if (Test-Path -LiteralPath $syncScript) {
    node $syncScript $newVersion
    if ($LASTEXITCODE -ne 0) { throw "sync-website.js failed" }
    Write-Host "  Verified website files synced with $tag" -ForegroundColor Green
}

# Step 3: verify release notes exist and are not the default placeholder
Write-Host ""
Write-Host "==== Step 2: verify release notes ====" -ForegroundColor Cyan
$relNotesPath = Join-Path $repoRoot "docs/releases/$tag.md"
if (-not (Test-Path -LiteralPath $relNotesPath)) {
    throw "Missing release notes: $relNotesPath`nPlease create this file before releasing."
}
$notesContent = Get-Content -LiteralPath $relNotesPath -Encoding UTF8 -Raw
$placeholders = @(
    "Automatic updates and feature enhancements",
    "Release automation improvements"
)
$isPlaceholder = $false
foreach ($ph in $placeholders) {
    if ($notesContent -match [regex]::Escape($ph)) { $isPlaceholder = $true; break }
}
if ($isPlaceholder) {
    Write-Host ""
    Write-Host "  WARNING: Release notes still contain placeholder text." -ForegroundColor Yellow
    Write-Host "  File: $relNotesPath" -ForegroundColor Yellow
    Write-Host ""
    $confirm = Read-Host "  Continue releasing with placeholder notes? (y/N)"
    if ($confirm -ne 'y' -and $confirm -ne 'Y') {
        Write-Host "  Aborted. Please edit $relNotesPath and run 'pnpm run release' again." -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "  Release notes look good: $relNotesPath" -ForegroundColor Green
}

# Step 4: auto-format & pre-flight checks
Write-Host ""
Write-Host "==== Step 3: auto-format & verify code ====" -ForegroundColor Cyan
Write-Host "  Formatting Rust code..." -ForegroundColor DarkGray
cargo fmt --manifest-path (Join-Path $repoRoot 'src-tauri/Cargo.toml')
if ($LASTEXITCODE -ne 0) { throw "cargo fmt failed" }

Write-Host "  Running Clippy check..." -ForegroundColor DarkGray
cargo clippy --manifest-path (Join-Path $repoRoot 'src-tauri/Cargo.toml') -- -D warnings
if ($LASTEXITCODE -ne 0) { throw "cargo clippy failed" }

# Step 5: git commit
Write-Host ""
Write-Host "==== Step 4: git commit ====" -ForegroundColor Cyan
git add -A
git status --short
git commit -m "release: $tag"
if ($LASTEXITCODE -ne 0) { throw "git commit failed" }

# Step 6: create tag for BobWork tag-triggered release workflow and push
Write-Host ""
Write-Host "==== Step 5: git tag & push ====" -ForegroundColor Cyan
$headSha = (git rev-parse HEAD).Trim()
$tagExists = (git tag --list $tag | Out-String).Trim()
if ($tagExists) {
    $existingTagSha = (git rev-list -n 1 $tag | Out-String).Trim()
    if ($existingTagSha -ne $headSha) {
        throw "Tag $tag already exists on $existingTagSha (expected $headSha). Bump to a new version before releasing."
    }
    Write-Host "  Tag $tag already points to HEAD ($headSha)" -ForegroundColor DarkGray
} else {
    git tag $tag
    if ($LASTEXITCODE -ne 0) { throw "git tag $tag failed" }
}

git push origin main $tag
if ($LASTEXITCODE -ne 0) { throw "git push failed" }

Write-Host ""
Write-Host "Done! $tag pushed to GitHub (TF49/BobWork)." -ForegroundColor Green
Write-Host "GitHub Actions will build and publish the signed Bob Work release automatically." -ForegroundColor Green
Write-Host "Users will receive the update automatically when they next open the app." -ForegroundColor Green
