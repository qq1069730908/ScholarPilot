@echo off
chcp 65001 >nul
title 科研助手启动器
cd /d "%~dp0"

echo 正在检查错过的定时任务...
".venv\Scripts\python.exe" scripts\catch_up.py -c "research-data\config.json"

echo 正在启动个人科研助手（后台 gateway + 浏览器工作台）...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0react-apple-pro\scripts\start-scholarpilot.ps1" %*

if errorlevel 1 (
  echo.
  echo 启动失败，请查看上方错误信息。
  pause
)
