@echo off
title RJ Auto Metadata
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0app.ps1" %*
