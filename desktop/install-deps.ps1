param(
  [string]$InstallDir = $PSScriptRoot
)

$ErrorActionPreference = "SilentlyContinue"

function Test-FFmpegAvailable {
  if (Get-Command ffmpeg -ErrorAction SilentlyContinue) { return $true }
  $candidates = @(
    (Join-Path $InstallDir "ffmpeg\bin\ffmpeg.exe"),
    "C:\ffmpeg\bin\ffmpeg.exe",
    "C:\Program Files\ffmpeg\bin\ffmpeg.exe",
    "C:\ProgramData\chocolatey\bin\ffmpeg.exe",
    (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\ffmpeg.exe")
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $true }
  }
  $wgDir = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"
  if (Test-Path $wgDir) {
    $found = Get-ChildItem -Path $wgDir -Filter "ffmpeg.exe" -Recurse -Depth 3 -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $true }
  }
  return $false
}

# 1. Install Microsoft Edge WebView2 Runtime if missing
$wv2KeyLM = "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$wv2KeyCU = "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$hasWv2 = ((Get-ItemProperty $wv2KeyLM -ErrorAction SilentlyContinue).pv) -or ((Get-ItemProperty $wv2KeyCU -ErrorAction SilentlyContinue).pv)

if (-not $hasWv2) {
  Write-Host "Installing Microsoft Edge WebView2 Runtime..."
  $wv2Boot = Join-Path $env:TEMP "MicrosoftEdgeWebView2Setup.exe"
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $wv2Boot -UseBasicParsing
    if (Test-Path $wv2Boot) {
      Start-Process -FilePath $wv2Boot -ArgumentList "/silent", "/install" -Wait
      Remove-Item $wv2Boot -Force -ErrorAction SilentlyContinue
    }
  } catch {}
}

# 2. Install FFmpeg + FFprobe if missing
if (-not (Test-FFmpegAvailable)) {
  Write-Host "FFmpeg not detected. Installing FFmpeg..."
  $installed = $false

  if (Get-Command winget -ErrorAction SilentlyContinue) {
    try {
      $p = Start-Process -FilePath "winget" -ArgumentList @("install", "--id", "Gyan.FFmpeg", "-e", "--accept-source-agreements", "--accept-package-agreements", "--disable-interactivity") -Wait -PassThru -NoNewWindow
      if ($p.ExitCode -eq 0 -and (Test-FFmpegAvailable)) {
        $installed = $true
      }
    } catch {}
  }

  if (-not $installed) {
    Write-Host "Downloading standalone FFmpeg package into $InstallDir\ffmpeg..."
    $zipPath = Join-Path $env:TEMP "pryst-ffmpeg.zip"
    $extractTmp = Join-Path $env:TEMP "pryst-ffmpeg-extract"
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $zipPath -UseBasicParsing
      if (Test-Path $zipPath) {
        Remove-Item -Recurse -Force $extractTmp -ErrorAction SilentlyContinue
        Expand-Archive -Path $zipPath -DestinationPath $extractTmp -Force
        $binFolder = Get-ChildItem -Path $extractTmp -Directory -Recurse | Where-Object { $_.Name -eq "bin" } | Select-Object -First 1
        if ($binFolder) {
          $destBin = Join-Path $InstallDir "ffmpeg\bin"
          New-Item -ItemType Directory -Force -Path $destBin | Out-Null
          Copy-Item (Join-Path $binFolder.FullName "ffmpeg.exe") $destBin -Force
          Copy-Item (Join-Path $binFolder.FullName "ffprobe.exe") $destBin -Force
        }
        Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force $extractTmp -ErrorAction SilentlyContinue
      }
    } catch {}
  }
}

exit 0
