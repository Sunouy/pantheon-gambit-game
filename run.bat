@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Pantheon Gambit - Server Launcher

echo.
echo   ==================================================
echo    Pantheon Gambit / Wan Shen Qi Ju
echo    One-click launcher (zero dependencies)
echo   ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [ERROR] Node.js not found.
  echo           Install Node.js 18+ from https://nodejs.org/
  echo           Then run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "server.js" (
  echo   [ERROR] server.js not found in %~dp0
  echo.
  pause
  exit /b 1
)

echo   Node.js version:
node --version
echo   Port:    8080  ^(change with: set PORT=8081^)
echo.
echo   Starting server... Open http://localhost:8080/ in your browser.
echo   Press Ctrl+C to stop.
echo.

node server.js
if errorlevel 1 (
  echo.
  echo   [ERROR] Server failed to start ^(port already in use?^).
  echo           Try: set PORT=8081   then   node server.js
  echo.
  pause
)
