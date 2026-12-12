@echo off
cd /d "%~dp0"
call npm install
call npm run build
echo.
echo Pronto! O instalador esta na pasta "dist".
pause
