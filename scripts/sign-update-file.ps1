param([Parameter(Mandatory = $true)][string]$FilePath)

$ErrorActionPreference = 'Stop'
$FilePath = [System.IO.Path]::GetFullPath($FilePath)
if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) { throw "Cannot sign missing file: $FilePath" }
$signaturePath = "$FilePath.sig"
if (Test-Path -LiteralPath $signaturePath) { Remove-Item -LiteralPath $signaturePath -Force }

# The pinned Tauri CLI 2.8.1 signer subcommand still reads the legacy names.
# Keep secrets in its environment, and restore the caller's environment afterwards.
$previousKey = $env:TAURI_PRIVATE_KEY
$previousPassword = $env:TAURI_PRIVATE_KEY_PASSWORD
try {
    $rawKey = if (-not [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
        $env:TAURI_SIGNING_PRIVATE_KEY
    } elseif (-not [string]::IsNullOrWhiteSpace($env:TAURI_PRIVATE_KEY)) {
        $env:TAURI_PRIVATE_KEY
    } else {
        $null
    }
    if ($null -ne $rawKey) {
        $key = $rawKey.Trim()
        if ([System.IO.File]::Exists($key)) { $key = [System.IO.File]::ReadAllText($key).Trim() }
        $env:TAURI_PRIVATE_KEY = $key
    }

    $password = if ($null -ne $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
    } elseif ($null -ne $env:TAURI_PRIVATE_KEY_PASSWORD) {
        $env:TAURI_PRIVATE_KEY_PASSWORD
    } else {
        ''
    }
    $password = $password.TrimEnd("`r", "`n")

    $signerArgs = @('exec', 'tauri', 'signer', 'sign', $FilePath)
    if ($password.Length -gt 0) {
        $env:TAURI_PRIVATE_KEY_PASSWORD = $password
    } else {
        Remove-Item Env:TAURI_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
        # In PowerShell/.NET, empty environment variables are omitted from child
        # processes. Pass --password= so Tauri CLI 2.8.1 receives an explicit
        # empty password for passwordless keys instead of prompting on CONIN$.
        $signerArgs += '--password='
    }

    Push-Location (Split-Path -Parent $PSScriptRoot)
    try {
        & pnpm @signerArgs
        if ($LASTEXITCODE -ne 0) { throw "Tauri signer failed for $FilePath (exit code $LASTEXITCODE)." }
    } finally { Pop-Location }
} finally {
    if ($null -eq $previousKey) {
        Remove-Item Env:TAURI_PRIVATE_KEY -ErrorAction SilentlyContinue
    } else {
        $env:TAURI_PRIVATE_KEY = $previousKey
    }
    if ($null -eq $previousPassword) {
        Remove-Item Env:TAURI_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    } else {
        $env:TAURI_PRIVATE_KEY_PASSWORD = $previousPassword
    }
}
if (-not (Test-Path -LiteralPath $signaturePath -PathType Leaf)) { throw "Signature was not generated: $signaturePath" }
if ([string]::IsNullOrWhiteSpace((Get-Content -LiteralPath $signaturePath -Raw -Encoding UTF8))) { throw "Signature is empty: $signaturePath" }
