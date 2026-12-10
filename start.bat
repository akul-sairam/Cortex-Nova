@echo off
setlocal
title MedicScribe EMS Backend
set "PROJECT_DIR=%~dp0"
set "BACKEND_DIR=%PROJECT_DIR%backend"

echo ==================================================
echo  Starting MedicScribe EMS - Offline Edge Backend
echo ==================================================
echo.

if not exist "%BACKEND_DIR%\main.py" (
    echo ERROR: Backend entry point not found: "%BACKEND_DIR%\main.py"
    pause
    exit /b 1
)

if exist "%PROJECT_DIR%.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%PROJECT_DIR%.venv\Scripts\python.exe"
) else (
    set "PYTHON_EXE=python"
    where python >nul 2>nul
    if errorlevel 1 (
        echo ERROR: Python was not found. Install Python or create a .venv virtual environment.
        pause
        exit /b 1
    )
)

echo Backend API : http://0.0.0.0:8000
echo Swagger Docs: http://127.0.0.1:8000/docs
echo Android USB : adb reverse tcp:8000 tcp:8000 (http://127.0.0.1:8000)
echo Android Emu : http://10.0.2.2:8000
echo.

cd /d "%BACKEND_DIR%"
"%PYTHON_EXE%" main.py
