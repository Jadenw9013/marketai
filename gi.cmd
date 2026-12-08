@echo off
rem Growth Intelligence CLI wrapper for Windows shells (PowerShell drops npm's -- separator).
call "%~dp0node_modules\.bin\tsx.cmd" "%~dp0src\cli\main.ts" %*
