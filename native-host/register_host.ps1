param(
  [Parameter(Mandatory = $true)]
  [string]$ExtensionId
)

$ErrorActionPreference = "Stop"

if ($ExtensionId -notmatch "^[a-p]{32}$") {
  throw "Invalid Chrome/Edge ExtensionId '$ExtensionId'. Copy the 32-character ID from chrome://extensions/."
}

$BinExe = Join-Path $env:LOCALAPPDATA "Aethera\bin\aethera_voice_host.exe"
if (-not (Test-Path $BinExe)) {
  throw "aethera_voice_host.exe not found at $BinExe. Run build_host.ps1 first."
}

$NativeDir = Join-Path $env:LOCALAPPDATA "Aethera\native-host"
New-Item -ItemType Directory -Force -Path $NativeDir | Out-Null
$ManifestPath = Join-Path $NativeDir "com.aethera.voice_host.json"

$ManifestObj = @{
  name = "com.aethera.voice_host"
  description = "AETHERA Offline Voice Recognition Native Messaging Host (Whisper.cpp)"
  path = $BinExe
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json -Depth 4

Set-Content -Path $ManifestPath -Value $ManifestObj -Encoding UTF8

# Register in Chrome and Edge HKCU NativeMessagingHosts
$RegPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.aethera.voice_host",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.aethera.voice_host"
)

foreach ($rp in $RegPaths) {
  New-Item -Path $rp -Force | Out-Null
  Set-ItemProperty -Path $rp -Name "(Default)" -Value $ManifestPath
}

Write-Host "Registered com.aethera.voice_host for Extension ID: $ExtensionId" -ForegroundColor Green
Write-Host "  Manifest -> $ManifestPath"
Write-Host "  Host EXE -> $BinExe"
