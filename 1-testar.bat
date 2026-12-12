@echo off
cd /d "%~dp0"
echo Instalando (so na primeira vez, pode demorar)...
call npm install
if errorlevel 1 ( echo Erro. Instale o Node.js em https://nodejs.org e tente de novo. & pause & exit /b )
call npm start
