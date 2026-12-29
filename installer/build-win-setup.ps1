<#
.SYNOPSIS
  Compiles SuperMegaPump-Setup.exe (the downloadable one-click bootstrapper).
#>
param(
  [string]$OutDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$src = Join-Path $PSScriptRoot "setup-win\SuperMegaPumpSetup.cs"
$icon = Join-Path $root "apps\desktop\build\icon.ico"
$out = Join-Path $OutDir "SuperMegaPump-Setup.exe"
$csc = @("$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
         "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe") |
       Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw "csc.exe (.NET Framework) not found." }
$a = @("/nologo", "/target:winexe", "/optimize+", "/out:$out")
if (Test-Path $icon) { $a += "/win32icon:$icon" }
$a += $src
& $csc @a
if ($LASTEXITCODE -ne 0) { throw "csc.exe failed with exit code $LASTEXITCODE" }
Write-Host "Created $out" -ForegroundColor Green
