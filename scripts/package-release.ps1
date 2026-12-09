param([string]$Tag)

$ErrorActionPreference = 'Stop'
# UTF-8 without BOM encoder (PowerShell 5.x Set-Content -Encoding UTF8 adds BOM)
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$repoRoot = Split-Path -Parent $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$tauri = Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri/tauri.conf.json') -Encoding UTF8 -Raw | ConvertFrom-Json
if (-not $Tag) { $Tag = "v$($package.version)" }
if ($Tag -cne "v$($package.version)" -or $tauri.version -cne $package.version) {
    throw 'Release tag, package.json and tauri.conf.json versions must match.'
}
if ($env:GITHUB_REF_TYPE -ceq 'tag' -and $env:GITHUB_REF_NAME -cne $Tag) {
    throw 'GitHub trigger tag must match the release tag and configured version.'
}

$buildRoot = Join-Path $repoRoot 'src-tauri/target/release'
$productName = if ($tauri.productName) { $tauri.productName } else { 'Bob Work' }
$installer = Join-Path $buildRoot "bundle/nsis/${productName}_$($package.version)_x64-setup.exe"
$binary = Join-Path $buildRoot 'ai-helper.exe'
foreach ($required in @($installer, $binary)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Missing release build: $required. Run pnpm tauri build --bundles nsis first."
    }
}

$assetRoot = Join-Path $repoRoot "release/$Tag"
$standaloneRoot = Join-Path $assetRoot 'standalone'
if (Test-Path -LiteralPath $standaloneRoot) {
    Remove-Item -LiteralPath $standaloneRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $standaloneRoot | Out-Null
$installerName = "Bob-Work-$Tag-Windows-x64-Setup.exe"
$zipName = "Bob-Work-$Tag-Windows-x64-Standalone.zip"
$destInstaller = Join-Path $assetRoot $installerName
Copy-Item -LiteralPath $installer -Destination $destInstaller -Force
Copy-Item -LiteralPath $binary -Destination (Join-Path $standaloneRoot 'ai-helper.exe') -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'LICENSE') -Destination (Join-Path $standaloneRoot 'LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'THIRD_PARTY_NOTICES.md') -Destination $standaloneRoot -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'docs/standalone-readme.txt') -Destination (Join-Path $standaloneRoot 'README.txt') -Force

$standaloneItems = [System.Collections.Generic.List[string]]::new()
foreach ($item in @(
    (Join-Path $standaloneRoot 'ai-helper.exe'),
    (Join-Path $standaloneRoot 'LICENSE.txt'),
    (Join-Path $standaloneRoot 'THIRD_PARTY_NOTICES.md'),
    (Join-Path $standaloneRoot 'README.txt')
)) {
    $standaloneItems.Add($item)
}

$bundledRuntimeDir = Join-Path $repoRoot 'src-tauri/resources/runtime'
if (Test-Path -LiteralPath (Join-Path $bundledRuntimeDir 'bob-work-runtime.exe') -PathType Leaf) {
    $standaloneRuntimeDir = Join-Path $standaloneRoot 'runtime'
    New-Item -ItemType Directory -Force -Path $standaloneRuntimeDir | Out-Null
    Get-ChildItem -LiteralPath $bundledRuntimeDir -File -Filter 'bob-work-runtime*' | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $standaloneRuntimeDir $_.Name) -Force
    }
    $standaloneItems.Add($standaloneRuntimeDir)
}

Compress-Archive -LiteralPath $standaloneItems.ToArray() -DestinationPath (Join-Path $assetRoot $zipName) -Force

$installerSig = "$installer.sig"
$sigName = "$installerName.sig"
$destSig = Join-Path $assetRoot $sigName
$latestJsonPath = Join-Path $assetRoot 'latest.json'
$latestSigPath = Join-Path $assetRoot 'latest.json.sig'
$hasSigningKey = -not [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY) -or -not [string]::IsNullOrWhiteSpace($env:TAURI_PRIVATE_KEY)

$shouldSign = $false
if (Test-Path -LiteralPath $installerSig -PathType Leaf) {
    Copy-Item -LiteralPath $installerSig -Destination $destSig -Force
    $shouldSign = $true
} elseif ($hasSigningKey) {
    & (Join-Path $PSScriptRoot 'sign-update-file.ps1') -FilePath $destInstaller
    $shouldSign = $true
}

if ($shouldSign) {
    $sigContent = (Get-Content -LiteralPath $destSig -Raw -Encoding UTF8).Trim()
    if ([string]::IsNullOrWhiteSpace($sigContent)) {
        throw "Installer signature is empty: $destSig"
    }

    $notesFile = Join-Path $repoRoot "docs/releases/$Tag.md"
    $notes = if (Test-Path -LiteralPath $notesFile) {
        Get-Content -LiteralPath $notesFile -Raw -Encoding UTF8
    } else {
        "Bob Work $Tag"
    }

    $repoSlug = if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_REPOSITORY)) { $env:GITHUB_REPOSITORY } else { 'TF49/BobWork' }
    $downloadUrl = "https://github.com/$repoSlug/releases/download/$Tag/$installerName"
    $sha256 = (Get-FileHash -LiteralPath $destInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
    $versionParts = $package.version.ToString().Split('.')
    $releaseSeq = ([int64]$versionParts[0] * 1000000) + ([int64]$versionParts[1] * 1000) + ([int64]$versionParts[2])

    $latestManifest = [ordered]@{
        schema_version = 1
        product = 'bob-work'
        channel = 'stable'
        version = $package.version
        release_seq = $releaseSeq
        notes = $notes.Trim()
        pub_date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        platforms = @{
            "windows-x86_64" = @{
                signature = $sigContent
                url = $downloadUrl
                sha256 = $sha256
            }
        }
    }

    $latestJsonContent = $latestManifest | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText($latestJsonPath, $latestJsonContent, $utf8NoBom)
    Write-Host "Generated update manifest: $latestJsonPath"

    & (Join-Path $PSScriptRoot 'sign-update-file.ps1') -FilePath $latestJsonPath
    $filesToCheck = @($installerName, $zipName, $sigName, 'latest.json', 'latest.json.sig')
} else {
    foreach ($stale in @($destSig, $latestJsonPath, $latestSigPath)) {
        if (Test-Path -LiteralPath $stale) {
            Remove-Item -LiteralPath $stale -Force
        }
    }
    Write-Host 'TAURI_SIGNING_PRIVATE_KEY not set; packaging unsigned Windows release assets (skipping .sig and latest.json).'
    $filesToCheck = @($installerName, $zipName)
}

$checksums = foreach ($name in $filesToCheck) {
    $filePath = Join-Path $assetRoot $name
    if (Test-Path -LiteralPath $filePath) {
        $hash = Get-FileHash -LiteralPath $filePath -Algorithm SHA256
        "$($hash.Hash.ToLowerInvariant())  $name"
    }
}
$checksumContent = ($checksums -join "`n") + "`n"
[System.IO.File]::WriteAllText((Join-Path $assetRoot 'SHA256SUMS.txt'), $checksumContent, $utf8NoBom)
Get-ChildItem -LiteralPath $assetRoot -File | Select-Object Name, Length
