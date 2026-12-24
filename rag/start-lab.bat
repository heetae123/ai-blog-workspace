@echo off
rem Starts the RAG lab. The first run creates .venv and installs what it needs.
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" py -3.12 -m venv .venv
if not exist ".venv\Scripts\python.exe" python -m venv .venv
if not exist ".venv\Scripts\python.exe" (
  echo Python 3.12 or newer is required: https://www.python.org/downloads/
  pause
  exit /b 1
)
if not exist ".venv\.lab-installed" (
  echo First run: installing, please wait...
  ".venv\Scripts\python.exe" -m pip install -e ".[api,pdf]" && type nul > ".venv\.lab-installed"
)
if not exist ".venv\.lab-installed" (
  echo Installation failed. Check your internet connection and run this file again.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m aibw_rag.cli serve
if errorlevel 1 (
  echo The lab stopped with an error. See the messages above.
  pause
  exit /b 1
)
