@echo off
rem Starts SDDG locally (AI service, API, web app). Double-click it, or run it from a terminal.
rem First run: creates the .env files and opens them in Notepad. Fill them in, save, and run it again.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local.ps1" %*
pause
