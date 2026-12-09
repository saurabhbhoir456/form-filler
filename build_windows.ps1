# Build Form Filler for Windows (PyInstaller + Inno Setup installer).
#
#   powershell -ExecutionPolicy Bypass -File .\build_windows.ps1
#
# Produces in dist\:
#   FormFiller-Setup.exe            Inno Setup installer (RECOMMENDED to share)
#   FormFiller-Tray\FormFiller.exe  windowed tray build (folder; installer payload)
#   FormFiller-Tray.exe             windowed tray build (single portable file)
#   FormFiller-Windows.zip          zipped tray folder (portable, folder format)
#   FormFiller\FormFiller.exe       console build (folder; debugging)
#   FormFiller.exe                  console build (single file)
#
# Requires: Python 3.10+ on PATH. For the installer step, Inno Setup 6:
#   winget install JRSoftware.InnoSetup
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "==> Installing dependencies (incl. PyInstaller, pystray, Pillow)..."
python -m pip install --upgrade pip
python -m pip install -r requirements.txt -r requirements-windows.txt

Write-Host "==> Generating icon (assets\icon.ico / icon.png)..."
python make_icon.py

Write-Host "==> Building console onedir app (dist\FormFiller\)..."
python -m PyInstaller --clean --noconfirm FormFiller.spec

Write-Host "==> Building tray (windowed) onedir app (dist\FormFiller-Tray\)..."
python -m PyInstaller --clean --noconfirm FormFiller-Tray.spec

Write-Host "==> Building single-file exes..."
python -m PyInstaller --clean --noconfirm --onefile --console `
    --name FormFiller-single --icon assets\icon.ico `
    --add-data "schema.json;." `
    --add-data "Perfect_Editable_Form1_fixed.pdf;." `
    --add-data "static;static" `
    --hidden-import uvicorn.logging `
    windows_launcher.py
if (Test-Path "dist\FormFiller-single.exe") {
    Move-Item -Force "dist\FormFiller-single.exe" "dist\FormFiller.exe"
}
python -m PyInstaller --clean --noconfirm --onefile --windowed `
    --name FormFiller-Tray --icon assets\icon.ico `
    --add-data "schema.json;." `
    --add-data "Perfect_Editable_Form1_fixed.pdf;." `
    --add-data "static;static" `
    --add-data "assets\icon.png;assets" `
    --hidden-import pystray._win32 `
    windows_tray_launcher.py

Write-Host "==> Copying end-user README into builds..."
foreach ($d in @("dist\FormFiller", "dist\FormFiller-Tray")) {
    if (Test-Path "WINDOWS_README.txt") { Copy-Item -Force "WINDOWS_README.txt" "$d\README.txt" }
}

Write-Host "==> Zipping tray folder -> dist\FormFiller-Windows.zip ..."
if (Test-Path "dist\FormFiller-Windows.zip") { Remove-Item "dist\FormFiller-Windows.zip" }
Compress-Archive -Path "dist\FormFiller-Tray" -DestinationPath "dist\FormFiller-Windows.zip" -CompressionLevel Optimal

Write-Host "==> Compiling Inno Setup installer (dist\FormFiller-Setup.exe)..."
$iscc = @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    "C:\Program Files\Inno Setup 6\ISCC.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($iscc) {
    & $iscc FormFiller.iss
    if ($LASTEXITCODE -ne 0) { throw "Inno Setup compile failed ($LASTEXITCODE)" }
} else {
    Write-Warning "ISCC.exe not found - skipping installer. Install it with: winget install JRSoftware.InnoSetup"
}

Write-Host ""
Write-Host "Done. Share dist\FormFiller-Setup.exe (installer) or dist\FormFiller-Windows.zip."
Write-Host "Double-click locally: Desktop/Start Menu 'Form Filler' after installing."
