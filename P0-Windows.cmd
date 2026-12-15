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
node probes\windows\run.mjs --open
set "result=%errorlevel%"
popd
pause
exit /b %result%
