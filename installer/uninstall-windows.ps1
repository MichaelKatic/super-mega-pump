<#
.SYNOPSIS
  Uninstalls Super Mega Pump: stops it, removes the Desktop shortcut and the install folder,
  and (optionally) deletes your chats and settings in ~\.super-mega-pump.

.DESCRIPTION
  Never touches your own Node.js, Git or pnpm, and never touches the original chat files of
  Claude Code, Codex or Antigravity (Super Mega Pump only ever keeps a copy of those).

  Your chats and settings (pump.db, import preferences, profiles) are KEPT unless you pass
  -RemoveData (or answer yes when asked), so reinstalling later picks up where you left off.
#>
param(
  [string]$InstallDir = "",
  # Also delete ~\.super-mega-pump (pump.db with imported chats, import prefs, profiles, logs).
  [switch]$RemoveData,
  # Don't ask questions (unattended / used by the visual uninstaller).
  [switch]$Yes,
  # Delete the install folder even if it has uncommitted or unpushed git changes.
  [switch]$Force,
  # Only print what would be removed (machine-readable SMP_* lines) and exit.
  [switch]$Check
)

$ErrorActionPreference = "Stop"

try {

function Test-SmpDir($dir) {
  return $dir -and
         (Test-Path (Join-Path $dir "package.json")) -and
         (Test-Path (Join-Path $dir "apps\desktop\package.json"))
}

function Resolve-InstallDir {
  if ($InstallDir) { return $InstallDir }
  # 1. Where the Desktop shortcut points (covers custom install locations)
  try {
    $lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Super Mega Pump.lnk"
    if (Test-Path $lnk) {
      $target = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath
      if ($target) {
        $d = Split-Path $target -Parent
        if (Test-SmpDir $d) { return $d }
      }
    }
  } catch {}
  # 2. Running from inside a checkout
  if ($PSScriptRoot) {
    $parent = Split-Path $PSScriptRoot -Parent
    if (Test-SmpDir $parent) { return $parent }
  }
  # 3. Default location used by the installer
  return (Join-Path $env:USERPROFILE "super-mega-pump")
}

$InstallDir = Resolve-InstallDir
if ($InstallDir) { $InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\') }
$pumpHome = if ($env:PUMP_HOME_DIR) { $env:PUMP_HOME_DIR } else { Join-Path $env:USERPROFILE ".super-mega-pump" }
$installFound = Test-SmpDir $InstallDir

# Safety: only ever delete a folder that really is a Super Mega Pump checkout.
if ($installFound) {
  $profile = $env:USERPROFILE.TrimEnd('\')
  $root = [IO.Path]::GetPathRoot($InstallDir).TrimEnd('\')
  if ($InstallDir -ieq $profile -or $InstallDir -ieq $root -or $InstallDir.Length -lt 8) {
    throw "Refusing to delete '$InstallDir'."
  }
}

# Local changes the user would lose
$dirty = $false
if ($installFound -and (Test-Path (Join-Path $InstallDir ".git")) -and (Get-Command git -ErrorAction SilentlyContinue)) {
  try {
    $status = git -C $InstallDir status --porcelain 2>$null
    $ahead = git -C $InstallDir rev-list --count "@{u}..HEAD" 2>$null
    if ($status -or ([int]("0" + $ahead) -gt 0)) { $dirty = $true }
  } catch {}
}

if ($Check) {
  Write-Output "SMP_INSTALL_DIR=$(if ($installFound) { $InstallDir } else { '' })"
  Write-Output "SMP_DIRTY=$(if ($dirty) { 1 } else { 0 })"
  Write-Output "SMP_DATA_DIR=$(if (Test-Path $pumpHome) { $pumpHome } else { '' })"
  exit 0
}

Write-Host ""
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "  Super Mega Pump - Windows Uninstaller  " -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

if (-not $installFound -and -not (Test-Path $pumpHome)) {
  Write-Host "Super Mega Pump doesn't appear to be installed (looked in $InstallDir)." -ForegroundColor Yellow
  exit 0
}

if ($installFound) { Write-Host "Install folder : $InstallDir" } else { Write-Host "Install folder : not found ($InstallDir)" -ForegroundColor Yellow }
Write-Host "Chats/settings : $pumpHome $(if (Test-Path $pumpHome) { '(exists)' } else { '(none)' })"
Write-Host ""

if ($dirty -and -not $Force) {
  Write-Host "The install folder has uncommitted or unpushed git changes that would be lost." -ForegroundColor Yellow
  if ($Yes) { Write-Host "Re-run with -Force to delete it anyway." -ForegroundColor Red; exit 2 }
  if ((Read-Host "Delete it anyway? (y/N)") -notmatch '^[yY]') { Write-Host "Cancelled."; exit 1 }
}

if (-not $Yes) {
  if ((Read-Host "Uninstall Super Mega Pump and DELETE the folder above? (y/N)") -notmatch '^[yY]') { Write-Host "Cancelled."; exit 1 }
  if (-not $RemoveData -and (Test-Path $pumpHome)) {
    Write-Host ""
    Write-Host "Your imported chats and settings can be kept so a reinstall picks up where you left off." -ForegroundColor Gray
    if ((Read-Host "Also delete your chats and settings? (y/N)") -match '^[yY]') { $RemoveData = $true }
  }
}

# Don't hold the folder we're about to delete as our working directory
Set-Location $env:TEMP

# --- 1. Stop anything running out of the install folder (app, daemon, private Node) ----------
if ($installFound) {
  Write-Host "Stopping Super Mega Pump..." -ForegroundColor Cyan
  $all = Get-CimInstance Win32_Process
  $skip = @{}
  $cur = $PID
  while ($cur -and -not $skip.ContainsKey($cur)) {   # ourselves + our parents (the GUI wrapper)
    $skip[$cur] = $true
    $p = $all | Where-Object { $_.ProcessId -eq $cur } | Select-Object -First 1
    $cur = if ($p) { $p.ParentProcessId } else { 0 }
  }
  $needle = $InstallDir + "\"
  $victims = $all | Where-Object {
    -not $skip.ContainsKey([int]$_.ProcessId) -and (
      ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($needle, [StringComparison]::OrdinalIgnoreCase)) -or
      ($_.CommandLine -and $_.CommandLine.IndexOf($InstallDir, [StringComparison]::OrdinalIgnoreCase) -ge 0)
    )
  }
  foreach ($v in $victims) {
    try { Stop-Process -Id $v.ProcessId -Force -ErrorAction Stop } catch {}
  }
  if ($victims) { Start-Sleep -Seconds 2 }
}

# --- 2. Desktop shortcut (only if it points into the install folder) ---------------------------
$lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Super Mega Pump.lnk"
if (Test-Path $lnk) {
  $pointsHere = $true
  try {
    $t = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath
    if ($installFound -and $t -and -not $t.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase)) { $pointsHere = $false }
  } catch {}
  if ($pointsHere) {
    Remove-Item $lnk -Force -ErrorAction SilentlyContinue
    Write-Host "Removed Desktop shortcut." -ForegroundColor Green
  }
}

# Removes a folder tree; cmd's rmdir copes with deep pnpm node_modules paths and read-only .git files.
function Remove-Tree($path) {
  for ($i = 0; $i -lt 3 -and (Test-Path $path); $i++) {
    cmd /c "rmdir /s /q `"$path`"" 2>$null | Out-Null
    if (Test-Path $path) { Start-Sleep -Seconds 2 }
  }
  return -not (Test-Path $path)
}

$failed = $false

# --- 3. Install folder ----------------------------------------------------------------------
if ($installFound) {
  Write-Host "Removing $InstallDir (this can take a minute)..." -ForegroundColor Cyan
  if (Remove-Tree $InstallDir) {
    Write-Host "Removed install folder." -ForegroundColor Green
  } else {
    Write-Host "Could not fully remove $InstallDir - something is still using it. Close Super Mega Pump / any terminal in that folder and run this again." -ForegroundColor Red
    $failed = $true
  }
}

# --- 4. Chats and settings (opt-in) -----------------------------------------------------------
if ($RemoveData -and (Test-Path $pumpHome)) {
  Write-Host "Deleting chats and settings in $pumpHome..." -ForegroundColor Cyan
  if (Remove-Tree $pumpHome) { Write-Host "Removed chats and settings." -ForegroundColor Green }
  else { Write-Host "Could not fully remove $pumpHome." -ForegroundColor Red; $failed = $true }
} elseif (Test-Path $pumpHome) {
  Write-Host "Kept your chats and settings in $pumpHome (delete that folder to remove them)." -ForegroundColor Gray
}

# --- 5. Setup leftovers ---------------------------------------------------------------------
foreach ($d in @("smp-setup", "smp-uninstall")) {
  $t = Join-Path ([IO.Path]::GetTempPath()) $d
  if (Test-Path $t) { Remove-Item $t -Recurse -Force -ErrorAction SilentlyContinue }
}

Write-Host ""
if ($failed) { Write-Host "Super Mega Pump was only partly uninstalled." -ForegroundColor Yellow; exit 3 }
Write-Host "Super Mega Pump has been uninstalled." -ForegroundColor Green
Write-Host "Your own Node.js, Git and pnpm were left as they were." -ForegroundColor Gray
Write-Host ""
} catch {
  Write-Host ""
  Write-Host "Uninstall failed: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  # Keep the window open when started by double-click / "Run with PowerShell" so output can be read.
  if (-not $Yes -and -not $Check -and [Environment]::UserInteractive) {
    try { [void](Read-Host "Press Enter to close") } catch {}
  }
}
