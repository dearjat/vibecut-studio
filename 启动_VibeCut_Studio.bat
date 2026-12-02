@echo off
chcp 65001 >nul
cd /d "%~dp0"
title VibeCut Studio (http://localhost:3888)

echo 正在清理旧的 3888 端口后台进程...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3888 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"

echo 正在当前可见桌面启动 VibeCut Studio...
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3888"
node server.mjs
pause
