@echo off
chcp 65001 >nul
title 退出科研助手
cd /d "%~dp0"

echo 正在停止后台 gateway（已安排的任务也将停止）...
".venv\Scripts\nanobot.exe" gateway stop -c "research-data\config.json"
echo.
pause
