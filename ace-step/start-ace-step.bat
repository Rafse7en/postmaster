@echo off
REM Start the ACE-Step v1.5 API service for Postmaster's repaint integration.
REM Edit ACESTEP_HOME if your ACE-Step-1.5 folder lives somewhere else.
set "ACESTEP_HOME=%USERPROFILE%\ACE-Step-1.5"
set "ACESTEP_CONFIG_PATH=acestep-v15-turbo"
if not exist "%ACESTEP_HOME%" (
  echo ACE-Step folder not found at %ACESTEP_HOME%
  echo Clone https://github.com/ace-step/ACE-Step-1.5.git there, or edit ACESTEP_HOME in this file.
  pause
  exit /b 1
)
cd /d "%ACESTEP_HOME%"
echo Starting ACE-Step API (turbo) on http://127.0.0.1:8001 ...
call uv run acestep-api
pause
