param([string]$BashPath)

# Runs the real packaging/finalizing scripts against disposable assets. No real
# installer, network request, or published release is used.
$ErrorActionPreference = 'Stop'
$tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$fixtureRoot = Join-Path $tempRoot ('bobwork-release-test-' + [guid]::NewGuid().ToString('N'))
$utf8 = [System.Text.UTF8Encoding]::new($false)
$previousRefType = $env:GITHUB_REF_TYPE
$previousRefName = $env:GITHUB_REF_NAME

function Assert-Release($Condition, [string]$Message) {
    if (-not $Condition) { throw "Release regression: $Message" }
}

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

function Write-Fixture([string]$Path, [string]$Content) {
    [System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path)) | Out-Null
    [System.IO.File]::WriteAllText($Path, $Content, $utf8)
}

function Assert-Rejected([scriptblock]$Action, [string]$ExpectedMessage) {
    $failure = $null
    try { & $Action } catch { $failure = $_.Exception.Message }
    Assert-Release ($null -ne $failure -and $failure.Contains($ExpectedMessage)) "Expected rejection containing '$ExpectedMessage'; got '$failure'."
}

function Write-MacosDmg([string]$Path, [string]$Architecture, [string]$Version = '0.0.5', [string]$Product = 'Bob Work') {
    $content = @(
        'APP_DIRECTORY=Bob Work.app'
        "CFBundleShortVersionString=$Version"
        "CFBundleDisplayName=$Product"
        'CFBundleExecutable=Bob Work'
        "BINARY_ARCH=$Architecture"
    ) -join "`n"
    Write-Fixture $Path $content
    return $content
}

function Assert-MacosRejected([string]$Tag, [string]$Target, [string]$ExpectedMessage) {
    $previousErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = ((& $BashPath './scripts/mock-package-driver.sh' $Tag $Target 2>&1) | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { [string]$_ }
        }) -join "`n"
        $exitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previousErrorAction }
    Assert-Release ($exitCode -ne 0 -and $output.Contains($ExpectedMessage)) "Expected macOS rejection '$ExpectedMessage'; got '$output'."
    Assert-Release (@(Get-ChildItem -LiteralPath (Join-Path $fixtureRoot 'tmp') -Directory).Count -eq 0) 'DMG validation left a temporary directory/mount behind.'
}

try {
    $env:GITHUB_REF_TYPE = 'branch'
    $env:GITHUB_REF_NAME = 'fixture-branch'
    New-Item -ItemType Directory -Path (Join-Path $fixtureRoot 'scripts') | Out-Null
    foreach ($name in @('package-macos.sh', 'package-release.ps1', 'finalize-update-manifest.ps1')) {
        $raw = Get-Content -LiteralPath (Join-Path $PSScriptRoot $name) -Encoding UTF8 -Raw
        if ($name.EndsWith('.sh')) { $raw = $raw -replace "`r`n", "`n" }
        Write-Fixture (Join-Path $fixtureRoot "scripts/$name") $raw
    }
    Write-Fixture (Join-Path $fixtureRoot 'package.json') '{"version":"0.0.5"}'
    Write-Fixture (Join-Path $fixtureRoot 'harness/apps/desktop/package.json') '{"version":"0.0.5"}'
    Write-Fixture (Join-Path $fixtureRoot 'docs/releases/v0.0.5.md') "# Bob Work v0.0.5`n`n- Test release notes`n"

    $mockDriver = @'
#!/usr/bin/env bash
export MOCK_TOOL_TRACE="$PWD/scripts/mock-tools.log"
export TMPDIR="$PWD/tmp"
mkdir -p "$TMPDIR"
node() {
  sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/p' "$3"
}
hdiutil() {
  if [[ "$1" == attach ]]; then
    [[ "$3 $4 $5" == '-readonly -nobrowse -mountpoint' ]] || return 94
    printf 'attach\n' >> "$MOCK_TOOL_TRACE"
    [[ "${MOCK_MOUNT_FAIL:-0}" == 0 ]] || return 17
    local app="$6/Bob Work.app"
    mkdir -p "$app/Contents/MacOS"
    sed -n '/^CFBundle/p' "$2" > "$app/Contents/Info.plist"
    sed -n 's/^BINARY_ARCH=//p' "$2" > "$app/Contents/MacOS/Bob Work"
  elif [[ "$1" == detach ]]; then
    printf 'detach\n' >> "$MOCK_TOOL_TRACE"
    [[ "${MOCK_DETACH_FAIL:-0}" == 0 || "$2" == -force ]] || return 19
    local app="${@: -1}/Bob Work.app"
    rm -f "$app/Contents/Info.plist" "$app/Contents/MacOS/Bob Work"
    rmdir "$app/Contents/MacOS" "$app/Contents" "$app"
  else return 93
  fi
}
plutil() {
  [[ "$1" == -extract && "$3 $4 $5" == 'raw -o -' ]] || return 92
  sed -n "s/^$2=//p" "$6"
}
lipo() { [[ "$1" == -archs ]] || return 91; cat "$2"; }
export -f node hdiutil plutil lipo
bash ./scripts/package-macos.sh "$@"
exit $?
'@ -replace "`r`n", "`n"
    Write-Fixture (Join-Path $fixtureRoot 'scripts/mock-package-driver.sh') $mockDriver

    if (-not $BashPath) {
        if ($env:ProgramFiles -and (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'Git/bin/bash.exe'))) {
            $BashPath = Join-Path $env:ProgramFiles 'Git/bin/bash.exe'
        } else { $BashPath = (Get-Command bash -ErrorAction Stop).Source }
    }

    $assetRoot = Join-Path $fixtureRoot 'release/v0.0.5'
    Push-Location $fixtureRoot
    try {
        Assert-MacosRejected v0.0.5 mac-x64 'Exact version/architecture DMG not found'
        Assert-MacosRejected v0.0.6 mac-arm64 'versions must match'
        Assert-MacosRejected v0.0.5 universal 'Unsupported macOS release target'

        $env:GITHUB_REF_TYPE = 'tag'
        $env:GITHUB_REF_NAME = 'v0.0.6'
        Assert-MacosRejected v0.0.5 mac-arm64 'GitHub trigger tag must match'
        Assert-Rejected { & (Join-Path $fixtureRoot 'scripts/package-release.ps1') -Tag v0.0.5 } 'GitHub trigger tag must match'
        Assert-Rejected { & (Join-Path $fixtureRoot 'scripts/finalize-update-manifest.ps1') -AssetRoot $assetRoot -Tag v0.0.5 } 'GitHub trigger tag must match'
        $env:GITHUB_REF_NAME = 'v0.0.5'

        foreach ($target in @('mac-arm64', 'mac-x64')) {
            $arch = if ($target -eq 'mac-arm64') { 'arm64' } else { 'x64' }
            $binaryArch = if ($target -eq 'mac-arm64') { 'arm64' } else { 'x86_64' }
            $dmgSource = Join-Path $fixtureRoot "harness/apps/desktop/.desktop-build/targets/$target/unsigned-artifacts/bob-work-0.0.5-$target-unsigned.dmg"
            $dmgContent = Write-MacosDmg $dmgSource $binaryArch
            & $BashPath './scripts/mock-package-driver.sh' v0.0.5 $target | Out-Null
            Assert-Release ($LASTEXITCODE -eq 0) "macOS packaging failed for $target."
            $dmg = Join-Path $assetRoot "BobWork-0.0.5-macos-$arch.dmg"
            Assert-Release ((Get-Content -LiteralPath $dmg -Raw -Encoding UTF8) -eq $dmgContent) 'Published DMG bytes must match the validated DMG.'
            Assert-Release (@(Get-ChildItem -LiteralPath (Join-Path $fixtureRoot 'tmp') -Directory).Count -eq 0) 'Successful DMG validation did not clean up.'
        }

        $armSource = Join-Path $fixtureRoot 'harness/apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/bob-work-0.0.5-mac-arm64-unsigned.dmg'
        $savedArm = Get-Content -LiteralPath $armSource -Raw -Encoding UTF8
        try {
            Write-MacosDmg $armSource 'arm64' '0.0.4' | Out-Null
            Assert-MacosRejected v0.0.5 mac-arm64 'DMG application version/product identity'
            Write-MacosDmg $armSource 'x86_64' '0.0.5' | Out-Null
            Assert-MacosRejected v0.0.5 mac-arm64 'DMG application binary does not match target architecture'
            Write-MacosDmg $armSource 'arm64' '0.0.5' 'Other App' | Out-Null
            Assert-MacosRejected v0.0.5 mac-arm64 'DMG application version/product identity'
        } finally { Write-Fixture $armSource $savedArm }

        $env:MOCK_MOUNT_FAIL = '1'
        try { Assert-MacosRejected v0.0.5 mac-arm64 'Cannot mount DMG for identity validation' }
        finally { Remove-Item Env:MOCK_MOUNT_FAIL }
        $env:MOCK_DETACH_FAIL = '1'
        try { Assert-MacosRejected v0.0.5 mac-arm64 'Cannot detach DMG validation mount' }
        finally { Remove-Item Env:MOCK_DETACH_FAIL }
    } finally { Pop-Location }

    $winSrcDir = Join-Path $fixtureRoot 'harness/apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts'
    Write-Fixture (Join-Path $winSrcDir 'bob-work-0.0.5-win-x64-unsigned.exe') 'fake Windows installer'
    Write-Fixture (Join-Path $winSrcDir 'win-unpacked/Bob Work.exe') 'fake unpacked app'
    & (Join-Path $fixtureRoot 'scripts/package-release.ps1') -Tag v0.0.5 | Out-Null
    Assert-Release (Test-Path -LiteralPath (Join-Path $assetRoot 'BobWork-0.0.5-windows-x64.exe')) 'Windows installer missing.'
    Assert-Release (Test-Path -LiteralPath (Join-Path $assetRoot 'BobWork-0.0.5-windows-x64-standalone.zip')) 'Windows standalone zip missing.'

    $finalizer = Join-Path $fixtureRoot 'scripts/finalize-update-manifest.ps1'
    & $finalizer -AssetRoot $assetRoot -Tag v0.0.5
    $manifest = Get-Content -LiteralPath (Join-Path $assetRoot 'latest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $expected = [ordered]@{
        'windows-x86_64' = 'BobWork-0.0.5-windows-x64.exe'
        'darwin-aarch64' = 'BobWork-0.0.5-macos-arm64.dmg'
        'darwin-x86_64'  = 'BobWork-0.0.5-macos-x64.dmg'
    }
    Assert-Release ($manifest.version -eq '0.0.5') 'Manifest version mismatch.'
    Assert-Release (@($manifest.platforms.PSObject.Properties).Count -eq 3) 'Final manifest must contain all three platforms.'
    foreach ($platform in $expected.Keys) {
        $entry = $manifest.platforms.$platform
        $artifact = Join-Path $assetRoot $expected[$platform]
        Assert-Release ($entry.url.EndsWith('/' + $expected[$platform])) "Wrong installer name for $platform."
        Assert-Release ($entry.sha256 -eq (Get-Sha256Hex $artifact)) "Wrong digest for $platform."
    }

    $sums = @{}
    foreach ($line in Get-Content -LiteralPath (Join-Path $assetRoot 'SHA256SUMS.txt') -Encoding UTF8) {
        Assert-Release ($line -match '^([a-f0-9]{64})  (.+)$') 'Malformed checksum entry.'
        $sums[$Matches[2]] = $Matches[1]
    }
    $published = @(Get-ChildItem -LiteralPath $assetRoot -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' })
    Assert-Release ($sums.Count -eq $published.Count -and -not $sums.ContainsKey('SHA256SUMS.txt')) 'Checksum coverage mismatch.'

    $armDmg = Join-Path $assetRoot 'BobWork-0.0.5-macos-arm64.dmg'
    Move-Item -LiteralPath $armDmg -Destination "$armDmg.held"
    try { Assert-Rejected { & $finalizer -AssetRoot $assetRoot -Tag v0.0.5 } 'Missing required darwin-aarch64' }
    finally { Move-Item -LiteralPath "$armDmg.held" -Destination $armDmg }

    Assert-Rejected { & $finalizer -AssetRoot $assetRoot -Tag v0.0.6 } 'versions must match'

    $global:LASTEXITCODE = 0
    Write-Host 'Release artifact regressions passed: DMG validation, Windows staging, three-platform latest.json, and SHA256SUMS.txt.'
} finally {
    $env:GITHUB_REF_TYPE = $previousRefType
    $env:GITHUB_REF_NAME = $previousRefName
    $cleanupPath = [System.IO.Path]::GetFullPath($fixtureRoot)
    if ($cleanupPath.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase) -and [System.IO.Path]::GetFileName($cleanupPath).StartsWith('bobwork-release-test-')) {
        Remove-Item -LiteralPath $cleanupPath -Recurse -Force
    }
}
