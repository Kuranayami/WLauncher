@echo off
title Build WLauncher Windows 11 Installer (.exe / .msi)
cd /d "%~dp0"
echo ====================================================================
echo   Building WLauncher Windows 11 Desktop Installer (Tauri v2)
echo ====================================================================
echo.
call npm.cmd run build:desktop
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Build failed! Make sure you ran setup-phase3-rust.bat and reopened your terminal.
  pause
  exit /b 1
)
echo.
echo ====================================================================
echo   SUCCESS! Your Windows 11 installers are ready in:
echo     apps\desktop\src-tauri\target\release\bundle\nsis\  (.exe)
echo     apps\desktop\src-tauri\target\release\bundle\msi\   (.msi)
echo ====================================================================
pause
