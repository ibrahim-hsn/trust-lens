$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$extDir = $PSScriptRoot
$outZip = Join-Path (Split-Path $extDir -Parent) "trustlens-chrome-webstore.zip"
$stage = Join-Path $env:TEMP "trustlens-cws-stage"

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
if (Test-Path $outZip) { Remove-Item $outZip -Force }

New-Item -ItemType Directory -Path $stage | Out-Null
$files = @(
  "manifest.json",
  "config.js",
  "background.js",
  "content.js",
  "analyzer.js",
  "popup.html",
  "popup.css",
  "popup.js",
  "privacy.html"
)

foreach ($f in $files) {
  Copy-Item (Join-Path $extDir $f) (Join-Path $stage $f)
}
Copy-Item (Join-Path $extDir "icons") (Join-Path $stage "icons") -Recurse

[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $outZip)
Remove-Item $stage -Recurse -Force
Write-Host "Built Chrome Web Store package: $outZip"
