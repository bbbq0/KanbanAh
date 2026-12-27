@echo off
rem Runs KanbanAh on this PC only. Close this window to stop it.
start "" http://localhost:8765/
python -m http.server 8765 --bind 127.0.0.1 --directory "%~dp0."
if errorlevel 1 pause
