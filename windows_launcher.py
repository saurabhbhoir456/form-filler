"""Windows launcher for Form Filler (PyInstaller entry point).

Double-clicking the built ``FormFiller.exe`` runs this file: it starts the
FastAPI/uvicorn server on a free localhost port (8000 preferred), opens the
default browser at the form UI, and keeps running until the console window
is closed.

Usage:
    python windows_launcher.py              # server + auto-open browser
    python windows_launcher.py --no-browser # server only (testing/CI)
    FormFiller.exe [--no-browser] [--port N]
"""
from __future__ import annotations

import multiprocessing
import socket
import sys
import threading
import time
import urllib.request
import webbrowser


def find_free_port(preferred: int = 8000) -> int:
    """Return `preferred` if free, else the next free port, else ephemeral."""
    for port in range(preferred, preferred + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_until_ready(url: str, timeout: float = 20.0) -> bool:
    deadline = time.time() + timeout
    health_url = url.rstrip("/") + "/api/health"
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(health_url, timeout=2) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.25)
    return False


def _open_browser_when_ready(url: str) -> None:
    if _wait_until_ready(url):
        webbrowser.open(url)
    else:  # pragma: no cover - server failed to start; banner already tells user the URL
        webbrowser.open(url)


def _parse_args(argv: list[str]) -> tuple[int, bool]:
    port = 8000
    no_browser = False
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--no-browser":
            no_browser = True
        elif arg == "--port" and i + 1 < len(argv):
            i += 1
            try:
                port = int(argv[i])
            except ValueError:
                pass
        elif arg.startswith("--port="):
            try:
                port = int(arg.split("=", 1)[1])
            except ValueError:
                pass
        i += 1
    return port, no_browser


def main() -> None:
    multiprocessing.freeze_support()
    preferred_port, no_browser = _parse_args(sys.argv[1:])
    port = find_free_port(preferred_port)
    url = f"http://127.0.0.1:{port}"

    print("=" * 62)
    print("  Form Filler")
    print("=" * 62)
    print(f"  Open this address in your browser:  {url}")
    if port != preferred_port:
        print(f"  (port {preferred_port} was busy, using {port} instead)")
    print("  Close this window to quit the app.")
    print("=" * 62, flush=True)

    if not no_browser:
        threading.Thread(target=_open_browser_when_ready, args=(url,), daemon=True).start()

    import uvicorn

    from main import app

    try:
        uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
    except KeyboardInterrupt:
        print("\nForm Filler stopped.")


if __name__ == "__main__":
    main()
