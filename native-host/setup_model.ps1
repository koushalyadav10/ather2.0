param(
  [string]$LocalModelPath = "",
  [string]$LocalWhisperZip = "",
  [string]$ExpectedModelSha256 = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
  [switch]$SkipDownload
)

$ErrorActionPreference = "Stop"

# Pinned official sources
$ModelUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin"
$WhisperZipUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip"

$BaseDir = Join-Path $env:LOCALAPPDATA "Aethera"
$ModelsDir = Join-Path $BaseDir "models"
$BinDir = Join-Path $BaseDir "bin"
$ModelDest = Join-Path $ModelsDir "ggml-small-q5_1.bin"
$ManifestDest = Join-Path $ModelsDir "manifest.sha256"

New-Item -ItemType Directory -Force -Path $ModelsDir | Out-Null
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host "=== AETHERA Offline Voice Setup (Explicit User-Initiated) ===" -ForegroundColor Cyan
Write-Host "Note: First-time installation downloads ~181 MB model + whisper.cpp binary (unless -LocalModelPath / -LocalWhisperZip are provided)."
Write-Host "Subsequent voice recognition runs 100% offline with zero internet." -ForegroundColor Green

$ProgressPreference = 'SilentlyContinue'
# 1. Install whisper-cli.exe
$TempZip = Join-Path $env:TEMP "aethera-whisper-bin-x64.zip"
if ($LocalWhisperZip -and (Test-Path $LocalWhisperZip)) {
  Copy-Item $LocalWhisperZip $TempZip -Force
} elseif (-not $SkipDownload) {
  Write-Host "Downloading whisper.cpp Windows x64 binary from $WhisperZipUrl ..."
  curl.exe -L --fail -sS -o $TempZip $WhisperZipUrl
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $WhisperZipUrl" }
}

if (Test-Path $TempZip) {
  $ZipHash = (Get-FileHash $TempZip -Algorithm SHA256).Hash.ToLower()
  Write-Host "whisper-bin-x64.zip SHA-256: $ZipHash"
  $ExtractDir = Join-Path $env:TEMP "aethera-whisper-extract"
  if (Test-Path $ExtractDir) { Remove-Item $ExtractDir -Recurse -Force }
  Expand-Archive -Path $TempZip -DestinationPath $ExtractDir -Force
  Get-ChildItem -Path $ExtractDir -Recurse -Include *.exe,*.dll | ForEach-Object {
    Copy-Item $_.FullName -Destination (Join-Path $BinDir $_.Name) -Force
  }
  Remove-Item $ExtractDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $TempZip -Force -ErrorAction SilentlyContinue
}

if (-not (Test-Path (Join-Path $BinDir "whisper-cli.exe"))) {
  throw "whisper-cli.exe was not found in $BinDir after setup."
}

# 2. Install ggml-small-q5_1.bin
if ($LocalModelPath -and (Test-Path $LocalModelPath)) {
  Write-Host "Copying local model from $LocalModelPath ..."
  Copy-Item $LocalModelPath $ModelDest -Force
} elseif (-not $SkipDownload) {
  Write-Host "Downloading ggml-small-q5_1.bin (~181 MB) from $ModelUrl ..."
  curl.exe -L --fail -sS -o $ModelDest $ModelUrl
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $ModelUrl" }
}

if (-not (Test-Path $ModelDest)) {
  throw "Model file missing at $ModelDest."
}

# 3. Compute and record SHA-256 integrity manifest
$ActualSha256 = (Get-FileHash $ModelDest -Algorithm SHA256).Hash.ToLower()
if ($ExpectedModelSha256.Length -eq 64 -and $ActualSha256 -ne $ExpectedModelSha256.ToLower()) {
  Remove-Item $ModelDest -Force -ErrorAction SilentlyContinue
  throw "SHA-256 mismatch! Expected $ExpectedModelSha256, got $ActualSha256. Model rejected."
}

$Manifest = @{
  model = "ggml-small-q5_1.bin"
  version = "whisper-small-q5_1-v1"
  sha256 = $ActualSha256
  source = $ModelUrl
  installedAt = (Get-Date).ToString("o")
} | ConvertTo-Json
Set-Content -Path $ManifestDest -Value $Manifest -Encoding UTF8

Write-Host "SUCCESS! Installed:" -ForegroundColor Green
Write-Host "  whisper-cli.exe -> $(Join-Path $BinDir 'whisper-cli.exe')"
Write-Host "  Model           -> $ModelDest"
Write-Host "  SHA-256         -> $ActualSha256"
Write-Host "  Manifest        -> $ManifestDest"
