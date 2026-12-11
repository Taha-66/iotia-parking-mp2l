# One-time install. Run from anywhere:  powershell -ExecutionPolicy Bypass -File 1_INSTALL.ps1
$code = Join-Path $PSScriptRoot '..\code' | Resolve-Path
Set-Location $code

Write-Host '== Node packages (dashboard + worker)' -ForegroundColor Cyan
npm.cmd install

Write-Host '== Python venv for the device (AI + MQTT)' -ForegroundColor Cyan
if (-not (Test-Path .venv)) { python -m venv .venv }
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r requirements-ai.txt

Write-Host '== Tests' -ForegroundColor Cyan
npm.cmd test
Write-Host 'Done. Next: 2_START_DEMO.ps1' -ForegroundColor Green
