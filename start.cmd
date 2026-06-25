@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   Listen Video Comprehension - starting in the background...
echo   เปิดเบราว์เซอร์ที่ http://localhost:5800
echo.
wscript "%~dp0start-hidden.vbs"
