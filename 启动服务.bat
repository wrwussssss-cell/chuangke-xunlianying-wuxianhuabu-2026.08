@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "APP_DIR=%~dp0"
set "CANVAS_LAUNCHER=%~f0"
if exist "%~dp0创.ico" powershell -NoProfile -ExecutionPolicy Bypass -Command "$base=$env:APP_DIR; $icon=Join-Path $base '创.ico'; $shell=New-Object -ComObject WScript.Shell; Get-ChildItem -LiteralPath $base -Filter *.lnk -File -ErrorAction SilentlyContinue | ForEach-Object { try { $s=$shell.CreateShortcut($_.FullName); if($s.TargetPath -and ([IO.Path]::GetFileName($s.TargetPath) -ieq '启动服务.bat')) { $s.IconLocation=($icon+',0'); $s.Save() } } catch {} }"

set "PYEXE=%~dp0python\python.exe"
if not exist "%PYEXE%" set "PYEXE=python"

set "LAN_IP=127.0.0.1"
for /f "usebackq delims=" %%I in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$ip=(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address } | Select-Object -First 1 -ExpandProperty IPv4Address).IPAddress; if(-not $ip){$ip=(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Sort-Object InterfaceMetric | Select-Object -First 1 -ExpandProperty IPAddress)}; if($ip){$ip}else{'127.0.0.1'}"`) do set "LAN_IP=%%I"
if not defined PORT set "PORT=3001"
set "APP_URL=http://127.0.0.1:%PORT%/"
set "CANVAS_HEALTH_URL=http://127.0.0.1:%PORT%/api/auth/status"
set "LAN_URL=http://%LAN_IP%:%PORT%/"

powershell -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%static\desktop\check-canvas-port.ps1"
if errorlevel 12 goto port_conflict
if errorlevel 11 (
  echo 此版本的画布正在启动。
  exit /b 0
)
if errorlevel 10 (
  start "" "%APP_URL%"
  exit /b 0
)
if errorlevel 1 goto port_conflict

echo Starting ComfyUI-API-Modelscope...
echo Local: %APP_URL%
echo LAN:   %LAN_URL%
echo Press Ctrl+C to stop.
echo.

start "" /b powershell -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%static\desktop\check-canvas-port.ps1" -WaitAndOpen
"%PYEXE%" main.py

echo.
echo Server stopped.
pause
exit /b 0

:port_conflict
echo 端口 %PORT% 已被另一版本或其他程序占用，请先关闭占用端口的程序再启动此版本。
pause
exit /b 1
