@echo off
title WLauncher Phase 3 - Install Rust for Windows 11 Tauri v2
echo ====================================================================
echo   Installing Rust (rustup) - MSVC & WebView2 are already detected!
echo ====================================================================
echo.
winget install --id Rustlang.Rustup --exact --accept-source-agreements --accept-package-agreements
echo.
echo ====================================================================
echo   Done! Close and reopen your terminal (or restart WLauncher build),
echo   then double-click: build-windows-app.bat
echo ====================================================================
pause
