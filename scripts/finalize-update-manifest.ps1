param(
    [Parameter(Mandatory = $true)][string]$AssetRoot,
    [string]$Tag
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$package = Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$desktopPkg = Get-Content -LiteralPath (Join-Path $repoRoot 'harness/apps/desktop/package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$version = $package.version

if (-not $Tag) { $Tag = "v$version" }
if ($Tag -cne "v$version" -or $desktopPkg.version -cne $version) {
    throw 'Release tag, root package.json, and harness/apps/desktop/package.json versions must match.'
}
if ($env:GITHUB_REF_TYPE -ceq 'tag' -and $env:GITHUB_REF_NAME -cne $Tag) {
    throw 'GitHub trigger tag must match the release tag and configured version.'
}

$assetRoot = [System.IO.Path]::GetFullPath($AssetRoot)
if (-not (Test-Path -LiteralPath $assetRoot -PathType Container)) {
    throw "Release asset directory does not exist: $assetRoot"
}

$repository = if ($env:GITHUB_REPOSITORY) { $env:GITHUB_REPOSITORY } else { 'TF49/BobWork' }

function Get-Sha256Hex([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
        $stream.Dispose()
    }
}

$platforms = [ordered]@{}
$requiredArtifacts = [ordered]@{
    'windows-x86_64' = "BobWork-$version-windows-x64.exe"
    'darwin-aarch64' = "BobWork-$version-macos-arm64.dmg"
    'darwin-x86_64'  = "BobWork-$version-macos-x64.dmg"
}
foreach ($platformKey in $requiredArtifacts.Keys) {
    $fileName = $requiredArtifacts[$platformKey]
    $artifactPath = Join-Path $assetRoot $fileName
    if (-not (Test-Path -LiteralPath $artifactPath -PathType Leaf)) {
        throw "Missing required $platformKey installer: $artifactPath"
    }
    $item = Get-Item -LiteralPath $artifactPath
    $platforms[$platformKey] = [ordered]@{
        url    = "https://github.com/$repository/releases/download/$Tag/$fileName"
        sha256 = Get-Sha256Hex $artifactPath
        size   = [int64]$item.Length
    }
}

$standaloneZip = Join-Path $assetRoot "BobWork-$version-windows-x64-standalone.zip"
if (-not (Test-Path -LiteralPath $standaloneZip -PathType Leaf)) {
    throw "Missing required Windows standalone archive: $standaloneZip"
}

$notesPath = Join-Path $repoRoot "docs/releases/$Tag.md"
$notes = if (Test-Path -LiteralPath $notesPath) {
    Get-Content -LiteralPath $notesPath -Raw -Encoding UTF8
} else {
    "Bob Work $Tag"
}

$coreVersion = ($version -split '-', 2)[0]
$versionParts = $coreVersion.Split('.')
$releaseSeq = ([int64]$versionParts[0] * 1000000) + ([int64]$versionParts[1] * 1000) + ([int64]$versionParts[2])
$channel = if ($version.Contains('-')) { 'nightly' } else { 'stable' }

$manifest = [ordered]@{
    schema_version = 1
    product        = 'bob-work'
    channel        = $channel
    version        = $version
    release_seq    = $releaseSeq
    notes          = $notes.Trim()
    pub_date       = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms      = $platforms
}

$manifestPath = Join-Path $assetRoot 'latest.json'
[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 8), $utf8NoBom)

$checksums = Get-ChildItem -LiteralPath $assetRoot -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object Name | ForEach-Object {
    "$(Get-Sha256Hex $_.FullName)  $($_.Name)"
}
[System.IO.File]::WriteAllText((Join-Path $assetRoot 'SHA256SUMS.txt'), (($checksums -join "`n") + "`n"), $utf8NoBom)
Write-Host "Final update manifest contains: $($platforms.Keys -join ', ')"
