@echo off
setlocal
title MedicScribe EMS Launcher
set "PROJECT_DIR=%~dp0"
set "BACKEND_DIR=%PROJECT_DIR%edge-ems-ai\backend"
set "FRONTEND_DIR=%PROJECT_DIR%edge-ems-ai\frontend"

echo ==================================================
echo  Starting MedicScribe EMS - Edge EMS AI System
echo ==================================================
echo.

if not exist "%BACKEND_DIR%\main.py" (
    echo ERROR: Backend entry point not found: "%BACKEND_DIR%\main.py"
    pause
    exit /b 1
)
if not exist "%FRONTEND_DIR%\package.json" (
    echo ERROR: Frontend package file not found: "%FRONTEND_DIR%\package.json"
    pause
    exit /b 1
)
echo Starting FastAPI Backend (Port 8000)...
if exist "%PROJECT_DIR%.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%PROJECT_DIR%.venv\Scripts\python.exe"
) else if exist "%PROJECT_DIR%edge-ems-ai\.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%PROJECT_DIR%edge-ems-ai\.venv\Scripts\python.exe"
) else (
    set "PYTHON_EXE=python"
)
if not exist "%PROJECT_DIR%.venv\Scripts\python.exe" if not exist "%PROJECT_DIR%edge-ems-ai\.venv\Scripts\python.exe" (
    where python >nul 2>nul
    if errorlevel 1 (
        echo ERROR: Python was not found. Install Python or create a project virtual environment.
        pause
        exit /b 1
    )
)
where npm >nul 2>nul
if errorlevel 1 (
    echo ERROR: npm was not found. Install Node.js and npm before starting the app.
    pause
    exit /b 1
)
if not exist "%FRONTEND_DIR%\node_modules\.bin\vite.cmd" (
    echo ERROR: Frontend dependencies are not installed.
    echo Run "npm ci" in "%FRONTEND_DIR%" and try again.
    pause
    exit /b 1
)

start "MedicScribe Backend" cmd /k "cd /d ""%BACKEND_DIR%"" && ""%PYTHON_EXE%"" main.py"

timeout /t 2 /nobreak >nul

echo Starting Vite Frontend (Port 5173)...
start "MedicScribe Frontend" cmd /k "cd /d ""%FRONTEND_DIR%"" && npm run dev"

timeout /t 3 /nobreak >nul

echo Opening browser at http://localhost:5173...
start http://localhost:5173

echo.
echo ==================================================
echo  Application is running!
echo  - Frontend: http://localhost:5173
echo  - Backend API: http://localhost:8000/docs
echo ==================================================
echo.

