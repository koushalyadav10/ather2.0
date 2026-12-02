@echo off
cd /d "%~dp0"
echo Starting AETHERA Desktop Agent on 127.0.0.1:8765 ...
python server.py
pause
