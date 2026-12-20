@echo off
chcp 65001 >nul
title WhatsApp-to-Ollama Bridge Bot
color 0A

echo ====================================================
echo    WhatsApp-to-Ollama Production Bridge Bot
echo ====================================================
echo.

:: Ensure we are in the project folder
cd /d "%~dp0"

:: 1. Verify Node.js is available
where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] Node.js is not found in your system PATH!
    echo Please install Node.js from https://nodejs.org
    echo.
    pause
    exit /b 1
)

:: 2. Check if local Ollama daemon is reachable
echo [1/3] Checking Ollama daemon (http://127.0.0.1:11434)...
curl.exe -s http://127.0.0.1:11434/api/version >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    echo [WARNING] Local Ollama is not responding on port 11434!
    echo Attempting to launch Ollama in the background...
    start "" ollama serve >nul 2>nul
    timeout /t 6 /nobreak >nul
    curl.exe -s http://127.0.0.1:11434/api/version >nul 2>nul
    if %ERRORLEVEL% NEQ 0 (
        color 0E
        echo [WARNING] Ollama did not respond immediately.
        echo Please ensure the Ollama application or 'ollama serve' is running.
        echo.
    ) else (
        echo [OK] Ollama started and connected successfully.
    )
) else (
    echo [OK] Ollama is online and healthy.
)

:: 3. Verify node_modules
echo [2/3] Checking project dependencies...
if not exist "node_modules\" (
    echo [INFO] Installing required dependencies...
    call npm.cmd install
    if %ERRORLEVEL% NEQ 0 (
        color 0C
        echo [ERROR] npm install encountered an error!
        pause
        exit /b 1
    )
) else (
    echo [OK] Dependencies are installed.
)

:: 4. Start the Bridge Bot
echo [3/3] Launching WhatsApp-to-Ollama Bridge...
echo.

:: Clear any orphaned Chrome instances and locks from previous runs
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe'\" | Where-Object { $_.CommandLine -like '*whatsapp-ollama-bridge*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul
del /f /q ".wwebjs_auth\session\SingletonLock" 2>nul
del /f /q ".wwebjs_auth\session\SingletonCookie" 2>nul
del /f /q ".wwebjs_auth\session\SingletonSocket" 2>nul
del /f /q ".wwebjs_auth\session\Default\LOCK" 2>nul
echo ====================================================
echo  Scan the terminal QR code if prompted.
echo  Default Model: qwen2.5-coder:3b (Fastest CPU)
echo  Cloud Models: OpenRouter (GPT, Claude, Gemini, Codex)
echo  Server Lifetime: 8 Hours (automatic shutdown)
echo  Normal chat in Self-Chat queries the active model.
echo  Send /help in Self-Chat for admin commands.
echo  Press Ctrl+C to stop the bot cleanly.
echo ====================================================
echo.

node index.js

:: If the process stops or crashes, keep window open so user can inspect error
echo.
echo ====================================================
echo  WhatsApp Bridge Bot process has stopped.
echo ====================================================
echo.
pause
