@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows.ps1" %*
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Installer exited with error code %ERRORLEVEL%.
  pause
  exit /b %ERRORLEVEL%
)
echo.
pause
