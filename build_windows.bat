@echo off
rem Double-click to build the Windows app (see build_windows.ps1).
powershell -ExecutionPolicy Bypass -File "%~dp0build_windows.ps1"
pause
