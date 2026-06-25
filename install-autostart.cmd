@echo off
setlocal
cd /d "%~dp0"

rem ===== Make Listen Video Comprehension auto-start on Windows login =====
rem Drops a shortcut to start-hidden.vbs into the Startup folder, so the
rem server comes up silently in the background and the browser opens once
rem it's ready - no console window stays open.

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "TARGET=%~dp0start-hidden.vbs"
set "LNK=%STARTUP%\ListenVideoComprehension.lnk"

powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('%LNK%'); $s.TargetPath='%TARGET%'; $s.WorkingDirectory='%~dp0'; $s.Description='Listen Video Comprehension - auto start in background'; $s.Save()"

if exist "%LNK%" (
  echo Installed: %LNK%
  echo Server will start silently in the background on next login, and open the browser once ready.
  echo To undo, run uninstall-autostart.cmd
) else (
  echo Failed to create the startup shortcut.
)
pause
endlocal
