<#
.SYNOPSIS
  Installs Super Mega Pump locally (keeping full git + editable source workspace),
  builds SuperMegaPump.exe in the project root, and creates a Desktop shortcut.
#>
param(
  [string]$InstallDir = "",
  [string]$RepoUrl = "https://github.com/MichaelKatic/super-mega-pump.git",
  [switch]$SkipInstallDeps,
  [switch]$SkipBuild,
  [switch]$NoDesktopShortcut,
  # Chat import choices from the setup wizard, e.g. "claude=1,codex=0,antigravity=1".
  [string]$ImportChoices = "",
  # 1 = also import chats from tools installed later.
  [string]$AutoImportNew = ""
)

$ErrorActionPreference = "Stop"

try {

function Ensure-Command($name, $hint, $wingetId) {
  if (Get-Command $name -ErrorAction SilentlyContinue) { return }
  if ($wingetId -and (Get-Command "winget" -ErrorAction SilentlyContinue)) {
    Write-Host "'$name' not found; installing $wingetId via winget..." -ForegroundColor Yellow
    winget install --id $wingetId -e --silent --accept-package-agreements --accept-source-agreements
    # Pick up the new PATH in this session
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
                [Environment]::GetEnvironmentVariable("Path", "User")
    if (Get-Command $name -ErrorAction SilentlyContinue) { return }
  }
  throw "Required tool '$name' was not found in PATH. $hint"
}

Write-Host ""
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "   Super Mega Pump - Windows Installer   " -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

# Detect whether we are running inside an existing Super Mega Pump workspace
$scriptParent = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$inExistingRepo = (Test-Path (Join-Path $scriptParent "package.json")) -and
                  (Test-Path (Join-Path $scriptParent "apps\desktop\package.json"))

if (-not $InstallDir) {
  if ($inExistingRepo) {
    $InstallDir = $scriptParent
  } else {
    $InstallDir = Join-Path $env:USERPROFILE "super-mega-pump"
  }
}

if (-not (Test-Path (Join-Path $InstallDir "package.json"))) {
  Ensure-Command "git" "Install Git for Windows from https://git-scm.com/" "Git.Git"
  Write-Host "Cloning Super Mega Pump (with full .git directory) into $InstallDir..." -ForegroundColor Yellow
  git clone $RepoUrl $InstallDir
  if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
} else {
  Write-Host "Using local project workspace: $InstallDir" -ForegroundColor Green
}

# Native deps (better-sqlite3, node-pty) only ship prebuilt binaries for Node LTS lines up to 24;
# newer Node would force a source build needing Python + C++ tools. Use an existing Node 20-24 if
# there is one; otherwise download a private portable Node 22 into <install dir>\.smp\node. That
# never touches (or needs admin for) whatever Node the user already has; the launcher puts it
# first in PATH for Super Mega Pump only.
function Get-NodeMajor {
  if (-not (Get-Command "node" -ErrorAction SilentlyContinue)) { return 0 }
  try { return [int](((node -v) -replace '^v','').Split('.')[0]) } catch { return 0 }
}
$privateNodeDir = Join-Path $InstallDir ".smp\node"
if (Test-Path (Join-Path $privateNodeDir "node.exe")) {
  $env:Path = "$privateNodeDir;$env:Path"
}
$nodeMajor = Get-NodeMajor
if ($nodeMajor -lt 20 -or $nodeMajor -gt 24) {
  if ($nodeMajor -gt 0) {
    Write-Host "Node v$nodeMajor is not supported (need 20-24); your Node is left untouched. Installing a private Node 22 for Super Mega Pump..." -ForegroundColor Yellow
  } else {
    Write-Host "Node.js not found; installing a private Node 22 for Super Mega Pump..." -ForegroundColor Yellow
  }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
  $index = Invoke-RestMethod "https://nodejs.org/dist/index.json"
  $rel = $index | Where-Object { $_.version -like "v22.*" -and $_.files -contains "win-x64-zip" } | Select-Object -First 1
  if (-not $rel) { throw "Could not find a Node 22 Windows build at nodejs.org." }
  $zipName = "node-$($rel.version)-win-x64"
  $tmp = Join-Path ([IO.Path]::GetTempPath()) "smp-node-$([guid]::NewGuid().ToString('N'))"
  New-Item -ItemType Directory -Force $tmp | Out-Null
  $zip = Join-Path $tmp "$zipName.zip"
  Write-Host "Downloading Node $($rel.version)..." -ForegroundColor Cyan
  Invoke-WebRequest "https://nodejs.org/dist/$($rel.version)/$zipName.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $tmp -Force
  New-Item -ItemType Directory -Force (Split-Path $privateNodeDir) | Out-Null
  if (Test-Path $privateNodeDir) { Remove-Item $privateNodeDir -Recurse -Force }
  Move-Item (Join-Path $tmp $zipName) $privateNodeDir
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  $env:Path = "$privateNodeDir;$env:Path"
  if ((Get-NodeMajor) -ne 22) { throw "Private Node 22 setup failed." }
  Write-Host "Using private Node $($rel.version) at $privateNodeDir" -ForegroundColor Green
}

# Ensure pnpm is available (for a private Node, its corepack shims land inside .smp\node)
if (-not (Get-Command "pnpm" -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $privateNodeDir "node.exe"))) {
  Write-Host "Enabling pnpm via corepack..." -ForegroundColor Yellow
  if (Get-Command "corepack" -ErrorAction SilentlyContinue) {
    corepack enable
    corepack prepare pnpm@latest --activate
  } else {
    npm install -g pnpm
  }
}

# Chat import choices (written before the app first runs so the first scan already honours them)
if ($ImportChoices -or $AutoImportNew) {
  $tools = [ordered]@{}
  foreach ($pair in ($ImportChoices -split ",")) {
    $kv = $pair.Split("=")
    if ($kv.Length -eq 2 -and $kv[0].Trim()) { $tools[$kv[0].Trim()] = ($kv[1].Trim() -eq "1") }
  }
  $pumpHome = if ($env:PUMP_HOME_DIR) { $env:PUMP_HOME_DIR } else { Join-Path $env:USERPROFILE ".super-mega-pump" }
  New-Item -ItemType Directory -Force $pumpHome | Out-Null
  $prefs = [ordered]@{ version = 1; tools = $tools; autoImportNew = ($AutoImportNew -ne "0") }
  $prefs | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $pumpHome "import-prefs.json") -Encoding UTF8
  Write-Host "Saved chat import preferences." -ForegroundColor Green
}

Push-Location $InstallDir
try {
  if (-not $SkipInstallDeps) {
    Write-Host "Installing dependencies (pnpm install)..." -ForegroundColor Cyan
    pnpm install
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed." }
  }

  if (-not $SkipBuild) {
    Write-Host "Building workspace packages (pnpm build)..." -ForegroundColor Cyan
    pnpm build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build failed." }
  }
} finally {
  Pop-Location
}

# Native launcher: prefer the prebuilt (CI-built, eventually signed) exe from the latest
# GitHub release; fall back to compiling it locally.
$exePath = Join-Path $InstallDir "SuperMegaPump.exe"
$launcherUrl = "https://github.com/MichaelKatic/super-mega-pump/releases/latest/download/SuperMegaPump.exe"
$gotPrebuilt = $false
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $launcherUrl -OutFile $exePath -UseBasicParsing
  $gotPrebuilt = (Test-Path $exePath) -and ((Get-Item $exePath).Length -gt 0)
  if ($gotPrebuilt) { Write-Host "Downloaded prebuilt SuperMegaPump.exe from the latest release." -ForegroundColor Green }
} catch {
  Write-Host "Prebuilt launcher unavailable ($($_.Exception.Message)); building locally..." -ForegroundColor Yellow
}
if (-not $gotPrebuilt) {
  $buildLauncher = Join-Path $InstallDir "installer\build-win-launcher.ps1"
  & $buildLauncher -ProjectRoot $InstallDir
}
$iconPath = Join-Path $InstallDir "apps\desktop\build\icon.ico"

if (-not $NoDesktopShortcut) {
  $desktopDir = [Environment]::GetFolderPath("Desktop")
  $shortcutPath = Join-Path $desktopDir "Super Mega Pump.lnk"
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($shortcutPath)
  $sc.TargetPath = $exePath
  $sc.WorkingDirectory = $InstallDir
  $sc.Description = "Launch Super Mega Pump"
  if (Test-Path $iconPath) {
    $sc.IconLocation = "$iconPath,0"
  }
  $sc.Save()
  Write-Host "Created Desktop shortcut: $shortcutPath" -ForegroundColor Green
}

Write-Host ""
Write-Host "Super Mega Pump is installed and ready!" -ForegroundColor Green
Write-Host "  Project directory : $InstallDir"
Write-Host "  Windows launcher  : $exePath"
Write-Host "  Desktop shortcut  : $(Join-Path ([Environment]::GetFolderPath('Desktop')) 'Super Mega Pump.lnk')"
Write-Host ""
} catch {
  Write-Host ""
  Write-Host "Install failed: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  # Keep the window open when started by double-click / "Run with PowerShell" so output can be read.
  if (-not $ImportChoices -and [Environment]::UserInteractive) {
    try { [void](Read-Host "Press Enter to close") } catch {}
  }
}
