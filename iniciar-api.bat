@echo off
title Finanzas API 50/30/20
cd /d "%~dp0"
echo Iniciando API de Finanzas 50/30/20 en http://localhost:3000 ...
echo Presiona Ctrl+C para detener el servidor.
start "" http://localhost:3000
node src/server.js
pause
