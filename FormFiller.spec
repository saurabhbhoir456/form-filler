# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the Windows build of Form Filler.

Build (onedir — recommended: fast startup, folder zips up for distribution):
    python -m PyInstaller --clean FormFiller.spec
    -> dist/FormFiller/FormFiller.exe  (+ dist/FormFiller/_internal/...)

The onefile (single-exe) variant is built by build_windows.ps1 with an
equivalent `pyinstaller --onefile ...` command.
"""
from PyInstaller.utils.hooks import collect_submodules

hiddenimports = (
    collect_submodules("uvicorn")
    + collect_submodules("fastapi")
    + ["uvicorn.logging", "uvicorn.loops.auto", "uvicorn.protocols.http.auto",
       "uvicorn.protocols.websockets.auto", "uvicorn.lifespan.on"]
)

a = Analysis(
    ["windows_launcher.py"],
    pathex=[],
    binaries=[],
    datas=[
        ("schema.json", "."),
        ("Perfect_Editable_Form1_fixed.pdf", "."),
        ("static", "static"),
    ],
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["make_marathi_demo.py", "fix_field_boxes.py", "fill_pdf.py", "test_app.py"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="FormFiller",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=True,
    icon="assets\\icon.ico",
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="FormFiller",
)
