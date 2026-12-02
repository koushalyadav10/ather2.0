$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostScript = Join-Path $ScriptDir "aethera_voice_host.py"
$BinDir = Join-Path $env:LOCALAPPDATA "Aethera\bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host "Building standalone aethera_voice_host.exe via PyInstaller..." -ForegroundColor Cyan
python -m PyInstaller `
  --noconfirm `
  --onefile `
  --console `
  --name aethera_voice_host `
  --distpath $BinDir `
  --workpath (Join-Path $env:TEMP "aethera-pyinstaller-work") `
  --specpath (Join-Path $env:TEMP "aethera-pyinstaller-spec") `
  $HostScript

$ExePath = Join-Path $BinDir "aethera_voice_host.exe"
if (-not (Test-Path $ExePath)) {
  throw "Failed to build $ExePath"
}

Write-Host "Built standalone Native Messaging Host -> $ExePath" -ForegroundColor Green
