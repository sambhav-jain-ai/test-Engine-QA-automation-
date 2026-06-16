@echo off
:: ══════════════════════════════════════════════════════════
:: TestEngine — Windows Quick Start
:: Double-click this file OR run it from PowerShell/CMD
:: ══════════════════════════════════════════════════════════

echo.
echo ╔═══════════════════════════════════════════════╗
echo ║         TestEngine QA Framework               ║
echo ║         Starting up...                        ║
echo ╚═══════════════════════════════════════════════╝
echo.

:: Move into backend folder where package.json lives
cd /d "%~dp0"

:: Check Node is installed
where node >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js is not installed or not in PATH.
    echo Download it from: https://nodejs.org/
    pause
    exit /b 1
)

:: Install dependencies (express, cors, multer, playwright etc.)
echo Installing dependencies...
call npm install
if errorlevel 1 (
    echo ERROR: npm install failed. Check your internet connection.
    pause
    exit /b 1
)

:: Install Playwright browsers if not already installed
echo.
echo Checking Playwright browsers...
call npx playwright install chromium --quiet
if errorlevel 1 (
    echo WARNING: Playwright browser install had issues. Continuing anyway...
)

:: Start the server
echo.
echo ══════════════════════════════════════════════════
echo   Server starting at http://127.0.0.1:8000
echo   Open that URL in your browser once you see
echo   the startup message below.
echo.
echo   Press Ctrl+C to stop the server.
echo ══════════════════════════════════════════════════
echo.

node server.js

pause
