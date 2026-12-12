@echo off
title ViewFinder - car photos by angle
cd /d "%~dp0"
echo ========================================================
echo   Starting ViewFinder...
echo ========================================================

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"

if errorlevel 1 (
    echo.
    echo   The server could not start - see the message above.
    echo   If port 8080 is busy, close the other ViewFinder window and try again.
    echo.
    pause
)
