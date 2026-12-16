[CmdletBinding()]
param(
  [string]$OwnerErp = $env:QUOTE_OWNER_ERP,
  [ValidateRange(1024,65535)]
  [int]$Port = 17841,
  [switch]$DryRun,
  [switch]$OpenDashboard
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$OwnerErp = ([string]$OwnerErp).Trim().ToLowerInvariant()
if ($OwnerErp -notmatch '^[a-z0-9][a-z0-9._-]{0,63}$') {
  throw '请通过 -OwnerErp 指定本人有效 ERP，不接受空值或共享账号。'
}
$requestedDryRun = [bool]$DryRun
$env:QUOTE_OWNER_ERP = $OwnerErp
$env:QUOTE_DASHBOARD_PORT = [string]$Port
$dashboardUrl = "http://127.0.0.1:$Port"
if ($requestedDryRun) { $env:QUOTE_DRY_RUN = '1' } else { $env:QUOTE_DRY_RUN = '0' }
$statePath = Join-Path $root 'state.json'
try {
  $state = Invoke-RestMethod -Uri "$dashboardUrl/api/state" -TimeoutSec 4
  if ($state.PSObject.Properties.Name -contains 'phase') {
    if ([string]$state.owner -ne $OwnerErp) { throw "$Port 端口已有其他 ERP 或服务实例，已拒绝接管。请先运行原目录的 stop.ps1 并核实状态。" }
    if ([bool]$state.dryRun -ne $requestedDryRun) { throw '现有实例运行模式不同。请先运行本目录 stop.ps1，再重新启动。' }
    if ($OpenDashboard) { Start-Process $dashboardUrl }
    [PSCustomObject]@{ running=$state.running; phase=$state.phase; owner=$state.owner; dryRun=$state.dryRun; pending=$state.totalPending; ownedPending=$state.ownedPending; approvable=$state.approvable; rejectable=$state.rejectable; approved=$state.approved; rejected=$state.rejected; failed=$state.failed; dashboard=$dashboardUrl } | ConvertTo-Json -Compress
    exit 0
  }
} catch [System.Management.Automation.RuntimeException] {
  if ($_.Exception.Message -match '已有其他 ERP|运行模式不同') { throw }
} catch {}
$stdout = Join-Path $root 'service.stdout.log'
$stderr = Join-Path $root 'service.stderr.log'
$process = Start-Process -FilePath 'node.exe' -ArgumentList @((Join-Path $root 'service.mjs')) -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 700
  try {
    $state = Invoke-RestMethod -Uri "$dashboardUrl/api/state" -TimeoutSec 3
    if ([string]$state.owner -eq $OwnerErp -and [bool]$state.dryRun -eq $requestedDryRun) {
      if ($OpenDashboard) { Start-Process $dashboardUrl }
      [PSCustomObject]@{ started=$true; pid=$process.Id; phase=$state.phase; owner=$state.owner; dryRun=$state.dryRun; approved=$state.approved; rejected=$state.rejected; dashboard=$dashboardUrl } | ConvertTo-Json -Compress
      exit 0
    }
  } catch {}
}
$detail = if (Test-Path -LiteralPath $stderr) { (Get-Content -LiteralPath $stderr -Tail 20 -ErrorAction SilentlyContinue) -join [Environment]::NewLine } else { '服务无错误输出' }
throw "报价服务未能启动：$detail"