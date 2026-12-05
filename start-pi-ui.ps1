param(
  [int]$Port = 3456,
  [string]$Cwd = "",
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverPath = Join-Path $scriptDir "server.mjs"

if (-not $Cwd) {
  $Cwd = (Get-Location).Path
}

$url = "http://127.0.0.1:$Port"

if (-not $NoBrowser) {
  Start-Job -ScriptBlock {
    param($u)
    Start-Sleep -Milliseconds 700
    Start-Process $u
  } -ArgumentList $url | Out-Null
}

Write-Host "Starting Pi Studio on $url ..." -ForegroundColor Cyan
& node $serverPath "--port=$Port" "--cwd=$Cwd"
