@echo off
title Install Prowlarr for WLauncher
echo ============================================
echo   Installing Prowlarr (Official WinGet)
echo ============================================
echo.
winget install --id TeamProwlarr.Prowlarr --exact --accept-source-agreements --accept-package-agreements
echo.
echo Done! Open http://localhost:9696 in your browser, copy your API key
echo from Settings ^> General ^> Security, and click "Sync All" in
echo WLauncher's Torrent Browser ^> Sources tab.
pause
