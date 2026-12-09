Form Filler - Windows
=====================

RECOMMENDED: INSTALLER (FormFiller-Setup.exe)
---------------------------------------------
1. Double-click FormFiller-Setup.exe and follow the wizard.
   Installs to %LOCALAPPDATA%\Programs\FormFiller (no admin rights needed),
   adds a Start Menu shortcut ("Form Filler") and, if ticked, a Desktop one.
2. Launch "Form Filler" from the Start Menu or Desktop.
   - No console window opens. The app runs in the system tray (near the
     clock, bottom-right) with the blue document-and-pencil icon.
   - Your browser opens automatically at http://127.0.0.1:8000 (if that
     port is busy, the next free port is used; the tray tooltip and menu
     show the actual address).
3. Fill the form, then Download / Preview the filled PDF as usual.
4. To quit: right-click the tray icon -> Quit. (Double-clicking the tray
   icon re-opens the form in your browser.)
5. To uninstall: Windows Settings -> Apps -> Form Filler -> Uninstall
   (or run unins000.exe in the install folder). Shortcuts are removed too.

PORTABLE OPTIONS (no install)
-----------------------------
- FormFiller-Tray.exe (single file): same tray app, no installer.
- FormFiller-Windows.zip: unzip, then run FormFiller-Tray\FormFiller.exe.
  Keep the _internal folder next to the exe.
- FormFiller.exe (single file, console build): shows a black window with
  the server address; close that window to quit. Handy for debugging.

Only one instance runs at a time: launching again just opens the browser
on the already-running app.

NOTES
-----
- No Python, pip, or internet needed. Everything runs locally on this PC -
  your form data never leaves it.
- Windows SmartScreen: these files are not code-signed, so the first launch
  may show "Windows protected your PC". Click "More info" -> "Run anyway".
  This is normal for locally-built unsigned apps.
- Your typed entries are saved as a browser draft on this PC. Use
  Save JSON in the app to keep a backup file.
- Antivirus note: PyInstaller one-file exes are occasionally flagged by
  overly aggressive AV heuristics. The installer / folder builds are the
  safer, faster-starting options if that happens.

REBUILDING (developers)
-----------------------
Needs Python 3.10+ and Inno Setup 6 for the installer
(winget install JRSoftware.InnoSetup). From the project folder:
    build_windows.bat
or: powershell -ExecutionPolicy Bypass -File .\build_windows.ps1
Outputs land in dist\ (see build_windows.ps1 header).
