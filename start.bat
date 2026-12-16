@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   Pantheon Gambit - starting server...
echo   Open http://localhost:8080/ in your browser when ready.
echo   Press Ctrl+C to stop.
echo.
node server.js
if errorlevel 1 (
  echo.
  echo   Node.js not found or failed. Install Node.js from https://nodejs.org/
  pause
)
