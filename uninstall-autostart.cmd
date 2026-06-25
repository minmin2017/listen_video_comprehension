@echo off
setlocal
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ListenVideoComprehension.lnk"
if exist "%LNK%" (
  del "%LNK%"
  echo Removed: %LNK%
) else (
  echo Nothing to remove - shortcut not found.
)
pause
endlocal
