$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$connectionPath = Join-Path $root 'connection.json'
if (-not (Test-Path -LiteralPath $connectionPath)) { throw '未找到 connection.json，无法核实目标进程。' }
$connection = Get-Content -Raw -LiteralPath $connectionPath | ConvertFrom-Json
$targetPid = [int]$connection.pid
if ($targetPid -le 0) { throw 'connection.json 中 PID 无效。' }
$process = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid"
if (-not $process) { [PSCustomObject]@{ stopped=$false; reason='进程已退出' } | ConvertTo-Json -Compress; exit 0 }
$expected = Join-Path $root 'service.mjs'
if ($process.Name -ne 'node.exe' -or ([string]$process.CommandLine).IndexOf($expected,[StringComparison]::OrdinalIgnoreCase) -lt 0) {
  throw "PID $targetPid 不是本目录服务，已拒绝停止。"
}
Stop-Process -Id $targetPid
[PSCustomObject]@{ stopped=$true; pid=$targetPid } | ConvertTo-Json -Compress