param(
    [Parameter(Mandatory=$false)]
    [string]$Message = "Bug fixes and improvements"
)

$ErrorActionPreference = 'Stop'

Write-Host @"
╔═══════════════════════════════════════════════════════════╗
║       🚀 Bob Work - Patch Version Release                 ║
╚═══════════════════════════════════════════════════════════╝
"@ -ForegroundColor Cyan

Write-Host "`n📝 更新说明: $Message`n" -ForegroundColor White

# 调用主版本升级脚本
& "$PSScriptRoot\bump-version.ps1"
