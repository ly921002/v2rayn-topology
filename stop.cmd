@echo off
chcp 65001 >nul
cd /d "%~dp0"
title v2rayN 网络拓扑 - 停止
node --disable-warning=ExperimentalWarning scripts/control.mjs stop %*
if errorlevel 1 pause
timeout /t 2 >nul
