param([string]$Tag)

$ErrorActionPreference = 'Stop'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$repoRoot = Split-Path -Parent $PSScriptRoot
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

$srcDir = Join-Path $repoRoot 'harness/apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts'
$installer = Join-Path $srcDir "bob-work-$version-win-x64-unsigned.exe"
$standaloneDir = Join-Path $srcDir 'win-unpacked'
$standaloneExe = Join-Path $standaloneDir 'Bob Work.exe'

if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
    throw "Expected unsigned Windows installer not found: $installer"
}
if (-not (Test-Path -LiteralPath $standaloneExe -PathType Leaf)) {
    throw "Expected unpacked Windows application not found: $standaloneExe"
}

$assetRoot = Join-Path $repoRoot "release/$Tag"
New-Item -ItemType Directory -Force -Path $assetRoot | Out-Null

$installerName = "BobWork-$version-windows-x64.exe"
$zipName = "BobWork-$version-windows-x64-standalone.zip"
$destInstaller = Join-Path $assetRoot $installerName
$destZip = Join-Path $assetRoot $zipName

Copy-Item -LiteralPath $installer -Destination $destInstaller -Force
if (Test-Path -LiteralPath $destZip) {
    Remove-Item -LiteralPath $destZip -Force
}

& tar.exe -a -cf $destZip -C $standaloneDir .
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $destZip -PathType Leaf)) {
    throw "Failed to archive standalone Windows build: $destZip"
}

$filesToCheck = @($installerName, $zipName)
$checksums = foreach ($name in $filesToCheck) {
    $filePath = Join-Path $assetRoot $name
    $hash = Get-FileHash -LiteralPath $filePath -Algorithm SHA256
    "$($hash.Hash.ToLowerInvariant())  $name"
}
[System.IO.File]::WriteAllText((Join-Path $assetRoot 'SHA256SUMS.txt'), (($checksums -join "`n") + "`n"), $utf8NoBom)
Get-ChildItem -LiteralPath $assetRoot -File | Select-Object Name, Length
