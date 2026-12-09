"""Windowed tray launcher for Form Filler (no console window).

This is the entry point for the installer build: ``FormFiller.exe`` run
from the system tray. It starts the FastAPI/uvicorn server in a background
thread, opens the browser once healthy, and shows a tray icon whose menu
offers **Open Form Filler** and **Quit**. Double-clicking the tray icon
opens the form. Only one instance runs at a time (a second launch just
opens the browser on the running instance).

Usage:
    FormFiller.exe [--port N] [--no-browser]
    python windows_tray_launcher.py [--port N] [--no-browser] [--no-tray]

``--no-tray`` (debugging/testing only) blocks in the foreground like
``windows_launcher.py`` instead of showing the tray icon.
"""
from __future__ import annotations

import asyncio
import multiprocessing
import os
import socket
import sys
import threading
import urllib.request
import webbrowser
from pathlib import Path

from windows_launcher import _parse_args, _wait_until_ready, find_free_port

_LOCK_PORT = 47831  # single-instance lock (held for the process lifetime)
_lock_sock: socket.socket | None = None


def _log(*args) -> None:
    """Print if a console exists (windowed exes have stdout=None)."""
    try:
        print(*args, flush=True)
    except Exception:
        pass


def _url_file() -> Path | None:
    base = os.environ.get("LOCALAPPDATA")
    if not base:
        return None
    return Path(base) / "FormFiller" / "current_url.txt"


def _acquire_single_instance() -> bool:
    """True if this process holds the lock (i.e. is the first instance)."""
    global _lock_sock
    _lock_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        _lock_sock.bind(("127.0.0.1", _LOCK_PORT))
        _lock_sock.listen(1)
        return True
    except OSError:
        _lock_sock.close()
        _lock_sock = None
        return False


def _running_url(preferred_port: int) -> str:
    f = _url_file()
    try:
        if f is not None and f.exists():
            text = f.read_text(encoding="utf-8").strip()
            if text:
                return text
    except Exception:
        pass
    return f"http://127.0.0.1:{preferred_port}"


def _load_tray_image():
    from PIL import Image

    from pdf_fill import BASE_DIR

    candidate = BASE_DIR / "assets" / "icon.png"
    try:
        if candidate.exists():
            return Image.open(candidate).convert("RGBA").resize((64, 64))
    except Exception:
        pass
    # Fallback: plain blue rounded square (should not happen in built exes).
    img = Image.new("RGBA", (64, 64), (37, 99, 235, 255))
    return img


def main() -> None:
    multiprocessing.freeze_support()
    argv = sys.argv[1:]
    no_tray = "--no-tray" in argv
    preferred_port, no_browser = _parse_args([a for a in argv if a != "--no-tray"])

    if not _acquire_single_instance():
        url = _running_url(preferred_port)
        _log(f"Form Filler is already running at {url}")
        if not no_browser:
            webbrowser.open(url)
        return

    port = find_free_port(preferred_port)
    url = f"http://127.0.0.1:{port}"
    url_file = _url_file()
    try:
        if url_file is not None:
            url_file.parent.mkdir(parents=True, exist_ok=True)
            url_file.write_text(url, encoding="utf-8")
    except Exception:
        url_file = None

    def _cleanup() -> None:
        try:
            if url_file is not None and url_file.exists() and url_file.read_text(encoding="utf-8").strip() == url:
                url_file.unlink()
        except Exception:
            pass

    import uvicorn

    from main import app

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", log_config=None)
    server = uvicorn.Server(config)

    def _serve() -> None:
        try:
            asyncio.run(server.serve())
        except Exception as exc:  # pragma: no cover - defensive
            _log(f"Server error: {exc}")

    server_thread = threading.Thread(target=_serve, daemon=True, name="formfiller-server")
    server_thread.start()

    if not no_browser:
        def _open_when_ready() -> None:
            _wait_until_ready(url)
            webbrowser.open(url)

        threading.Thread(target=_open_when_ready, daemon=True).start()
    _log(f"Form Filler running at {url}")

    if no_tray:
        try:
            server_thread.join()
        except KeyboardInterrupt:
            server.should_exit = True
        finally:
            _cleanup()
        return

    try:
        import pystray
    except Exception:  # pragma: no cover - pystray is bundled in built exes
        _log("pystray unavailable; running without tray icon")
        try:
            server_thread.join()
        except KeyboardInterrupt:
            server.should_exit = True
        finally:
            _cleanup()
        return

    icon_holder: dict = {}

    def _on_open(icon, item):  # noqa: ARG001
        webbrowser.open(url)

    def _on_quit(icon, item):  # noqa: ARG001
        _log("Quitting Form Filler...")
        server.should_exit = True
        _cleanup()
        icon.stop()

    menu = pystray.Menu(
        pystray.MenuItem(f"Running at {url}", None, enabled=False),
        pystray.MenuItem("Open Form Filler", _on_open, default=True),
        pystray.MenuItem("Quit", _on_quit),
    )
    icon = pystray.Icon(
        "FormFiller",
        _load_tray_image(),
        f"Form Filler ({url})",
        menu,
    )
    icon_holder["icon"] = icon
    try:
        icon.run()
    finally:
        server.should_exit = True
        _cleanup()


if __name__ == "__main__":
    main()
