@echo off
setlocal enabledelayedexpansion

:: Force working directory to the script folder
cd /d "%~dp0"

:: 1. Check if .venv exists; if missing, create and configure it
if not exist .venv (
    echo [.venv not found] Creating virtual environment...
    python -m venv .venv
    call .venv\Scripts\activate.bat
    python -m pip install --upgrade pip
    if exist requirements.txt (
        echo [requirements.txt found] Installing dependencies...
        python -m pip install -r requirements.txt
    )
) else (
    echo [.venv found] Activating virtual environment...
    call .venv\Scripts\activate.bat
)

:: 2. Check if .env exists; if found, load environment variables
if exist .env (
    echo [.env found] Loading environment variables...
    for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
        set "key=%%A"
        set "val=%%B"
        if defined key (
            set "key=!key: =!"
            if not "!key:~0,1!"=="#" (
                if defined val (
                    if "!val:~0,1!"=="\"" set "val=!val:~1,-1!"
                    if "!val:~0,1!"=="'" set "val=!val:~1,-1!"
                )
                set "!key!=!val!"
            )
        )
    )
) else (
    echo [.env not found] Running with default environment variables.
)

:: 3. Launch browser in background after 5-second delay
start "" cmd /c "timeout /t 5 /nobreak >nul & start http://localhost:41007"

:: 4. Start Flask app
python app.py