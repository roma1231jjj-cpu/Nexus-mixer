#Requires -Version 5.1
<#
.SYNOPSIS
  Build, sign and publish a Nexus-Mixer release to GitHub.

.DESCRIPTION
  Requires a GitHub token with `repo` scope in GITHUB_TOKEN and the updater
  private key in TAURI_SIGNING_PRIVATE_KEY (path or literal key).

.EXAMPLE
  $env:GITHUB_TOKEN = "..."
  $env:TAURI_SIGNING_PRIVATE_KEY = "C:\Users\me\.tauri\nexus-updater.key"
  powershell -ExecutionPolicy Bypass -File scripts\release.ps1
#>
param(
  [switch]$SkipBuild,
  [string]$Notes = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$pkg = Get-Content package.json -Raw | ConvertFrom-Json
$version = $pkg.version
$tag = "v$version"
$repo = "roma1231jjj-cpu/Nexus-mixer"
$token = $env:GITHUB_TOKEN
if (-not $token) { throw "GITHUB_TOKEN is not set." }
if (-not $env:TAURI_SIGNING_PRIVATE_KEY) { throw "TAURI_SIGNING_PRIVATE_KEY is not set." }

# A release where package.json, tauri.conf.json and Cargo.toml disagree ships a
# broken updater: the app compares its own version against latest.json.
$tauriConf = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
if ($tauriConf.version -ne $version) { throw "version mismatch: package.json $version vs tauri.conf.json $($tauriConf.version)" }
$cargo = Get-Content src-tauri/Cargo.toml -Raw
if ($cargo -notmatch "(?m)^version\s*=\s*`"$([regex]::Escape($version))`"") { throw "version mismatch: src-tauri/Cargo.toml does not declare $version" }

$nsisDir = Join-Path $root "src-tauri/target/release/bundle/nsis"
$installer = Join-Path $nsisDir "Nexus-Mixer_${version}_x64-setup.exe"
$signature = "$installer.sig"

if (-not $SkipBuild) {
  Write-Host "Building frontend..." -ForegroundColor Cyan
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "frontend build failed" }

  Write-Host "Building signed NSIS release..." -ForegroundColor Cyan
  npx tauri build --bundles nsis
  if ($LASTEXITCODE -ne 0) { throw "tauri build failed" }
}

if (-not (Test-Path $installer)) { throw "installer not found: $installer" }
if (-not (Test-Path $signature)) { throw "updater signature not found: $signature" }

$sigText = (Get-Content $signature -Raw).Trim()
$installerUrl = "https://github.com/$repo/releases/download/$tag/Nexus-Mixer_${version}_x64-setup.exe"
$latest = [ordered]@{
  version = $version
  notes = if ($Notes) { $Notes } else { "Nexus-Mixer $version" }
  pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = [ordered]@{
    "windows-x86_64" = [ordered]@{
      signature = $sigText
      url = $installerUrl
    }
  }
}
$latestPath = Join-Path $nsisDir "latest.json"
$json = $latest | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText($latestPath, $json, (New-Object System.Text.UTF8Encoding($false)))

# Three distribution formats live together, separated from the working tree.
$releaseDir = Join-Path $root "release/$tag"
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
$portableExeName = "Nexus-Mixer_${version}_x64-portable.exe"
$portableZipName = "Nexus-Mixer-${version}-portable.zip"
$portableExe = Join-Path $releaseDir $portableExeName
$portable = Join-Path $releaseDir $portableZipName
$exe = Join-Path $root "src-tauri/target/release/nexus-mixer.exe"
if (-not (Test-Path $exe)) { throw "portable executable not found: $exe" }
Copy-Item $exe $portableExe -Force

$portableReadme = Join-Path $releaseDir "README-PORTABLE.txt"
@"
Nexus-Mixer $version — Nexus × АутSquad
Портативная сборка. Запустите $portableExeName. Установка не требуется.
Для виртуальных кабелей нужен Virtual Audio Cable 4.70.
"@ | Set-Content -Path $portableReadme -Encoding UTF8

$portableStage = Join-Path $env:TEMP "nexus-portable-$version"
if (Test-Path $portableStage) { Remove-Item $portableStage -Recurse -Force }
New-Item -ItemType Directory -Path $portableStage | Out-Null
Copy-Item $portableExe (Join-Path $portableStage "nexus-mixer.exe") -Force
Copy-Item $portableReadme (Join-Path $portableStage "README-PORTABLE.txt") -Force
# Voice AI sidecar travels with the portable build (script + requirements);
# the user creates the venv on first run (see README-AI.txt).
$aiStage = Join-Path $portableStage "tools\ai-sidecar"
New-Item -ItemType Directory -Path $aiStage -Force | Out-Null
Copy-Item (Join-Path $root "tools\ai-sidecar\sidecar.py") $aiStage -Force
Copy-Item (Join-Path $root "tools\ai-sidecar\rvc_stream.py") $aiStage -Force
Copy-Item (Join-Path $root "tools\ai-sidecar\requirements.txt") $aiStage -Force
Copy-Item (Join-Path $root "tools\ai-sidecar\README-AI.txt") $aiStage -Force
Compress-Archive -Path (Join-Path $portableStage "*") -DestinationPath $portable -Force
Remove-Item $portableStage -Recurse -Force

Copy-Item $installer (Join-Path $releaseDir (Split-Path $installer -Leaf)) -Force
Copy-Item $signature (Join-Path $releaseDir (Split-Path $signature -Leaf)) -Force
Copy-Item $latestPath (Join-Path $releaseDir "latest.json") -Force
Get-ChildItem $releaseDir -File | Where-Object { $_.Name -ne "SHA256SUMS.txt" } |
  Get-FileHash -Algorithm SHA256 |
  ForEach-Object { "$($_.Hash.ToLower())  $([IO.Path]::GetFileName($_.Path))" } |
  Set-Content -Path (Join-Path $releaseDir "SHA256SUMS.txt") -Encoding ASCII

$headers = @{
  Authorization = "Bearer $token"
  Accept = "application/vnd.github+json"
  "X-GitHub-Api-Version" = "2022-11-28"
}

# Create the release once. If it already exists, reuse it and upload missing assets.
$release = $null
$release = $null
try {
  $release = Invoke-RestMethod -Method Get -Uri "https://api.github.com/repos/$repo/releases/tags/$tag" -Headers $headers
} catch {
  $body = [ordered]@{
    tag_name = $tag
    target_commitish = "main"
    name = "Nexus-Mixer $version"
    body = if ($Notes) { $Notes } else { [IO.File]::ReadAllText((Join-Path $root "CHANGELOG.md"), [Text.Encoding]::UTF8) }
    draft = $false
    prerelease = $false
  } | ConvertTo-Json -Depth 5
  # Windows PowerShell 5.1 serialises a string body as ISO-8859-1, which turns
  # Cyrillic into "?" and makes GitHub answer "Problems parsing JSON". Send the
  # body as explicit UTF-8 bytes instead.
  $bodyBytes = [Text.Encoding]::UTF8.GetBytes($body)
  $release = Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$repo/releases" -Headers $headers -Body $bodyBytes -ContentType "application/json; charset=utf-8"
  Write-Host "Created release $tag" -ForegroundColor Green
}

$assets = @($installer, $signature, $latestPath, $portableExe, $portable, (Join-Path $releaseDir "SHA256SUMS.txt"))

foreach ($asset in $assets) {
  $name = Split-Path $asset -Leaf
  $existing = @($release.assets) | Where-Object { $_.name -eq $name }
  if ($existing) {
    Write-Host "Asset already exists: $name" -ForegroundColor DarkGray
    continue
  }
# PS 5.1's -replace choked on this template once already; Split is boring and
# reliable. upload_url looks like .../assets{?name,label}.
$uploadBase = ($release.upload_url.Split('{'))[0]
$uploadUrl = "${uploadBase}?name=$([Uri]::EscapeDataString($name))"
  Write-Host "Uploading $name..." -ForegroundColor Cyan
  Invoke-RestMethod -Method Post -Uri $uploadUrl -Headers $headers -ContentType "application/octet-stream" -InFile $asset | Out-Null
}

Write-Host "Release published: https://github.com/$repo/releases/tag/$tag" -ForegroundColor Green
Write-Host "Updater manifest: https://github.com/$repo/releases/latest/download/latest.json"

# The whole point of 0.5.7's post-mortem: never trust that the uploads landed.
# Re-read the release and the manifest exactly as the updater would.
$published = Invoke-RestMethod -Method Get -Uri "https://api.github.com/repos/$repo/releases/tags/$tag" -Headers $headers
$expectedNames = @($installer, $signature, $latestPath, $portableExe, $portable) | ForEach-Object { Split-Path $_ -Leaf }
$missing = @($expectedNames | Where-Object { $name = $_; -not (@($published.assets) | Where-Object { $_.name -eq $name }) })
if ($missing.Count -gt 0) { throw "release is missing assets: $($missing -join ', ')" }
$manifest = Invoke-RestMethod -Method Get -Uri "https://github.com/$repo/releases/download/$tag/latest.json"
if ($manifest.version -ne $version) { throw "latest.json advertises version $($manifest.version), expected $version" }
if (-not $manifest.platforms."windows-x86_64".signature) { throw "latest.json has no windows-x86_64 signature" }
Write-Host "Verified: all assets present, latest.json points at $version with a signature." -ForegroundColor Green
