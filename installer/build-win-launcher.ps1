<#
.SYNOPSIS
  Compiles SuperMegaPump.exe into the project root with the official Turbo Prism P icon.
#>
param(
  [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$ErrorActionPreference = "Stop"

$src = Join-Path $PSScriptRoot "launcher-win\SuperMegaPumpLauncher.cs"
$outExe = Join-Path $ProjectRoot "SuperMegaPump.exe"
$iconPath = Join-Path $ProjectRoot "apps\desktop\build\icon.ico"

$cscCandidates = @(
  "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
  "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
  throw "Could not locate Windows .NET Framework csc.exe to build SuperMegaPump.exe."
}

$cscArgs = @(
  "/nologo",
  "/target:winexe",
  "/optimize+",
  "/out:$outExe",
  "/reference:System.Core.dll",
  "/reference:System.Management.dll",
  "/reference:System.Windows.Forms.dll"
)
if (Test-Path $iconPath) {
  $cscArgs += "/win32icon:$iconPath"
}
$cscArgs += $src

Write-Host "Building SuperMegaPump.exe..." -ForegroundColor Cyan
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) {
  throw "csc.exe failed with exit code $LASTEXITCODE"
}

Write-Host "Created $outExe" -ForegroundColor Green
