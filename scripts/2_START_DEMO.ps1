# Starts the 3 local parts in separate windows:
#   1. worker  (MQTT <-> Supabase bridge)
#   2. device  (webcam AI inference + simulated barrier)
#   3. dashboard on http://127.0.0.1:3000
# Usage:  powershell -ExecutionPolicy Bypass -File 2_START_DEMO.ps1 [-Image C:\path\car.jpg] [-NoDashboard]
param([string]$Image, [switch]$NoDashboard)
$code = (Join-Path $PSScriptRoot '..\code' | Resolve-Path).Path

Start-Process powershell -WorkingDirectory $code -ArgumentList '-NoExit', '-Command', '$host.UI.RawUI.WindowTitle=''Worker''; npm.cmd run worker'

if ($Image) { $deviceArgs = "--image `"$Image`"" } else { $deviceArgs = '--camera 0' }
Start-Process powershell -WorkingDirectory $code -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='Device'; .\.venv\Scripts\python.exe device/main.py $deviceArgs"

if (-not $NoDashboard) {
    Start-Process powershell -WorkingDirectory $code -ArgumentList '-NoExit', '-Command', '$host.UI.RawUI.WindowTitle=''Dashboard''; npm.cmd run dev'
    Start-Sleep -Seconds 6
    Start-Process 'http://127.0.0.1:3000'
}
Write-Host 'Started. Webcam window: press q to quit. Close the other windows to stop.' -ForegroundColor Green
