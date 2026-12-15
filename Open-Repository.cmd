@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1 || (
    echo Node.js 24 is required.
    popd
    pause
    exit /b 2
)
set "STCA_TASK_ID="
set /p "STCA_TASK_ID=Paste full task ID and press Enter: "
if not defined STCA_TASK_ID (
    popd
    exit /b 2
)
node probes\explorer\run.mjs --open --direct
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
