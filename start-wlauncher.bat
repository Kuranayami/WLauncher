@echo off
title WLauncher - Localhost Watch Together Server
cd /d "%~dp0"
echo Starting WLauncher (Server + Web UI)...
npm.cmd run start
pause
