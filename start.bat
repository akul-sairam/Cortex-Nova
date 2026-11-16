@echo off
title MedicScribe EMS Launcher
cd /d "%~dp0"

echo ==================================================
echo  Starting MedicScribe EMS - Edge EMS AI System
echo ==================================================
echo.

set "BACKEND_DIR=%~dp0backend"
if exist "%~dp0edge-ems-ai\backend" set "BACKEND_DIR=%~dp0edge-ems-ai\backend"

set "FRONTEND_DIR=%~dp0frontend"
if exist "%~dp0edge-ems-ai\frontend" set "FRONTEND_DIR=%~dp0edge-ems-ai\frontend"

echo Starting FastAPI Backend (Port 8000)...
if exist "%~dp0.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
) else (
    set "PYTHON_EXE=python"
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

