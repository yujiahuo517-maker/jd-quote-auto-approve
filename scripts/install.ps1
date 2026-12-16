[CmdletBinding()]
param([string]$Destination = (Join-Path $env:USERPROFILE '.joycode\quote-auto-approve'))
$ErrorActionPreference = 'Stop'
$skillRoot = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $skillRoot 'assets'
if (Test-Path -LiteralPath $Destination) { throw "目标目录已存在，为避免覆盖本地配置和运行记录，已停止：$Destination" }
New-Item -ItemType Directory -Path $Destination | Out-Null
foreach ($name in @('service.mjs','dashboard.html','run.ps1','stop.ps1','open-login.mjs')) {
  Copy-Item -LiteralPath (Join-Path $assets $name) -Destination (Join-Path $Destination $name)
}
[PSCustomObject]@{ installed=$true; destination=$Destination; next="node `"$Destination\open-login.mjs`" 登录后，再运行 run.ps1 -OwnerErp <本人ERP> -DryRun" } | ConvertTo-Json -Compress