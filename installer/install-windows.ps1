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
  [switch]$NoDesktopShortcut
)

$ErrorActionPreference = "Stop"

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

# Native deps (better-sqlite3, node-pty) only ship prebuilt binaries for Node LTS lines up to 24.
# Newer Node would force a source build needing Python + C++ tools, so pin Node 22.
$nodeOk = $false
if (Get-Command "node" -ErrorAction SilentlyContinue) {
  $major = [int](((node -v) -replace '^v','').Split('.')[0])
  $nodeOk = ($major -ge 20 -and $major -le 24)
  if (-not $nodeOk) { Write-Host "Node v$major is not supported (need 20-24); installing Node 22..." -ForegroundColor Yellow }
}
if (-not $nodeOk) {
  if (-not (Get-Command "winget" -ErrorAction SilentlyContinue)) {
    throw "Node.js 20-24 is required. Install Node 22 LTS from https://nodejs.org/"
  }
  # The Node MSI refuses to downgrade (exit 1603), so remove a too-new winget-managed Node first.
  if (Get-Command "node" -ErrorAction SilentlyContinue) {
    foreach ($id in @("OpenJS.NodeJS.LTS", "OpenJS.NodeJS")) {
      $listed = winget list --id $id -e --accept-source-agreements 2>$null | Out-String
      if ($listed -match [regex]::Escape($id)) {
        Write-Host "Uninstalling $id (expect an administrator prompt)..." -ForegroundColor Yellow
        winget uninstall --id $id -e --silent --accept-source-agreements
      }
    }
  }
  winget install --id OpenJS.NodeJS.22 -e --silent --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
              [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not (Get-Command "node" -ErrorAction SilentlyContinue)) { throw "Node.js install failed." }
  $major = [int](((node -v) -replace '^v','').Split('.')[0])
  if ($major -lt 20 -or $major -gt 24) { throw "Node v$major is still active in PATH. Uninstall it (Settings > Apps), then re-run this installer." }
}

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

# Ensure pnpm is available
if (-not (Get-Command "pnpm" -ErrorAction SilentlyContinue)) {
  Write-Host "pnpm not found; enabling via corepack..." -ForegroundColor Yellow
  if (Get-Command "corepack" -ErrorAction SilentlyContinue) {
    corepack enable
    corepack prepare pnpm@latest --activate
  } else {
    npm install -g pnpm
  }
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
