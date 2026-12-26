@echo off
setlocal
title Discipline Bridge
rem ---- EDIT THIS LINE only if you move the python-bridge folder ----
set "BRIDGE=%USERPROFILE%\Downloads\discipline-trading-app\edgeflo-mvp\python-bridge"
rem ------------------------------------------------------------------

echo ============================================
echo   Discipline Bridge  (leave this window open)
echo ============================================
echo Folder: %BRIDGE%
echo.

if not exist "%BRIDGE%\fetch_and_push.py" ( echo ERROR: fetch_and_push.py not found in that folder. & goto :fail )
if not exist "%BRIDGE%\venv\Scripts\python.exe" ( echo ERROR: venv not found. In PowerShell run: cd "%BRIDGE%" ; python -m venv venv ; .\venv\Scripts\python.exe -m pip install -r requirements.txt & goto :fail )
if not exist "%BRIDGE%\.env" ( echo ERROR: .env not found. It must contain BACKEND_URL and SCANNER_INGEST_KEY. & goto :fail )

tasklist /FI "IMAGENAME eq terminal64.exe" 2>NUL | find /I "terminal64.exe" >NUL
if errorlevel 1 echo NOTE: MetaTrader 5 does not look open. Open it and log in to your XM account.
echo.

cd /d "%BRIDGE%"
:run
echo [%date% %time%] starting bridge...
powershell -NoProfile -Command "& '%BRIDGE%\venv\Scripts\python.exe' -u '%BRIDGE%\fetch_and_push.py' 2>&1 | Tee-Object -FilePath '%BRIDGE%\bridge.log' -Append"
echo.
echo Bridge stopped. Restarting in 10 seconds (close this window to quit)...
timeout /t 10 >NUL
goto :run

:fail
echo.
echo Fix the problem above, then run this file again.
pause
