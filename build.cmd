@echo off
rem Builds the Windows app and its installer into build\.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0desktop\build.ps1" %*
exit /b %errorlevel%
