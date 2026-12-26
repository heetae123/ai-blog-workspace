@echo off
chcp 65001 >nul
rem Starts the RAG lab. The first run creates .venv and installs what it needs.
rem Extra arguments go to "aibw-rag serve", for example --no-open --port 8791.
rem Keep this file UTF-8 without BOM with CRLF lines. Korean text only on plain echo lines.
rem pushd, not cd: it also works when the file is started from a network path. If the folder
rem cannot be entered, or is not the lab's, nothing is created or removed anywhere else.
pushd "%~dp0" 2>nul
if errorlevel 1 goto wrong_folder
if not exist "pyproject.toml" goto wrong_folder
if not exist "aibw_rag\cli.py" goto wrong_folder

rem .lab-installed is written only after a successful install. A .venv without it is kept only
rem when everything the lab needs can be imported; otherwise it is half made and is rebuilt.
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" goto rebuild
if exist ".venv\.lab-installed" goto serve
"%PY%" -c "import numpy, fastapi, uvicorn, pypdf" >nul 2>nul
if errorlevel 1 goto rebuild
type nul > ".venv\.lab-installed"
goto serve

:rebuild
if exist ".venv" rmdir /s /q ".venv"
if exist ".venv" goto cannot_remove
set "CHECK=import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)"
set "BASE=py -3.12"
call %BASE% -c "%CHECK%" >nul 2>nul
if not errorlevel 1 goto install
set "BASE=py -3"
call %BASE% -c "%CHECK%" >nul 2>nul
if not errorlevel 1 goto install
set "BASE=python"
call %BASE% -c "%CHECK%" >nul 2>nul
if not errorlevel 1 goto install
goto no_python

:install
echo 처음 실행이라 필요한 것을 설치합니다. 몇 분 걸릴 수 있습니다.
call %BASE% -m venv .venv
if errorlevel 1 goto install_failed
"%PY%" -m pip install -e ".[api,pdf]"
if errorlevel 1 goto install_failed
type nul > ".venv\.lab-installed"

:serve
"%PY%" -m aibw_rag.cli serve %*
set "CODE=%ERRORLEVEL%"
rem -1073741510 is Ctrl+C, the normal way to stop.
if "%CODE%"=="0" exit /b 0
if "%CODE%"=="-1073741510" exit /b 0
echo 실험실이 오류로 멈췄습니다. 위에 나온 내용을 확인해 주세요.
pause
exit /b 1

:wrong_folder
echo 실험실 폴더를 열지 못했습니다.
echo 이 파일을 rag 폴더 안에 둔 채로 다시 실행해 주세요.
pause
exit /b 1

:no_python
echo 파이썬 3.12 이상이 필요합니다.
echo https://www.python.org/downloads/ 에서 내려받아 설치한 뒤 이 파일을 다시 실행해 주세요.
pause
exit /b 1

:cannot_remove
echo 설치가 덜 된 .venv 폴더를 지우지 못했습니다.
echo 실험실 창을 모두 닫고 .venv 폴더를 지운 뒤 다시 실행해 주세요.
pause
exit /b 1

:install_failed
if exist ".venv" rmdir /s /q ".venv"
echo 설치하지 못했습니다.
echo 인터넷 연결을 확인한 뒤 이 파일을 다시 실행해 주세요.
pause
exit /b 1
