@echo off
chcp 65001 >nul
cd /d "%~dp0"
title v2rayN 网络拓扑 - 启动
node --disable-warning=ExperimentalWarning scripts/control.mjs start --open %*
if errorlevel 1 (
  pause
) else (
  timeout /t 2 >nul
)
