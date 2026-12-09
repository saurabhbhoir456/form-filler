"""Web app: schema-driven form UI that fills Perfect_Editable_Form1_fixed.pdf.

Run:
    pip install -r requirements.txt
    uvicorn main:app --reload   (or: python main.py)
Then open http://127.0.0.1:8000
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from pdf_fill import BASE_DIR, fill_pdf_bytes, known_field_names, load_schema

app = FastAPI(title="Filled Form PDF Generator", version="1.0.0")

STATIC_DIR = BASE_DIR / "static"


@app.get("/api/health")
def health() -> dict:
    schema = load_schema()
    return {
        "status": "ok",
        "template_pdf": schema.get("pdf_path"),
        "field_count": schema.get("field_count"),
    }


@app.get("/api/debug-env")
def debug_env() -> dict:
    """TEMPORARY diagnostic for the RAQM/FriBiDi issue on the deployment host."""
    import ctypes
    import os
    import platform
    import sys

    base = Path(__file__).resolve().parent
    info: dict = {
        "machine": platform.machine(),
        "platform": platform.platform(),
        "python": sys.version.split()[0],
        "base_dir": str(base),
        "native_fribidi_exists": (base / "native" / "libfribidi.so.0").exists(),
        "bundled_font_exists": (base / "fonts" / "NotoSansDevanagari-Regular.ttf").exists(),
    }
    try:
        info["base_list"] = sorted(os.listdir(base))
    except Exception as exc:  # pragma: no cover
        info["list_error"] = str(exc)
    lib = base / "native" / "libfribidi.so.0"
    if lib.exists():
        try:
            ctypes.CDLL(str(lib), mode=ctypes.RTLD_GLOBAL)
            info["preload"] = "ok"
        except Exception as exc:
            info["preload"] = f"FAIL {type(exc).__name__}: {exc}"
    try:
        import PIL
        from PIL import features

        info["pillow_version"] = PIL.__version__
        info["raqm"] = features.check("raqm")
    except Exception as exc:  # pragma: no cover
        info["pillow_error"] = str(exc)
    return info


@app.get("/api/schema")
def get_schema() -> dict:
    """Schema for the UI, with page numbers corrected from the PDF itself."""
    return load_schema()


@app.post("/api/fill")
async def fill(request: Request) -> Response:
    """Fill the template PDF and return it as a download.

    Body (either shape):
        {"values": {"p1_applicant_name": "Asha Patel", ...}, "flatten": false}
        {"p1_applicant_name": "Asha Patel", ...}          # flat dict also works
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Expected a JSON body.")

    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object.")

    flatten = bool(body.get("flatten", False))
    values = body.get("values", body)
    if not isinstance(values, dict):
        raise HTTPException(status_code=400, detail="'values' must be an object mapping field names to values.")

    known = known_field_names()
    unknown = [k for k in values if k not in known and k not in ("flatten", "values")]
    if unknown:
        # Be strict about typos in field names so users notice mapping mistakes.
        raise HTTPException(
            status_code=400,
            detail=f"Unknown field name(s): {', '.join(sorted(unknown)[:20])}",
        )

    try:
        # Devanagari (Marathi) values cannot be rendered by the template's
        # Helvetica fields, so route those fills through the shaped-font
        # stamping path in make_marathi_demo (Pillow + raqm + Nirmala Devanagari
        # font). Plain Latin/English fills keep using the normal pypdf fill.
        needs_devangari = any(
            re.search(r"[\u0900-\u097F]", str(v)) for v in values.values()
        )
        if needs_devangari:
            from make_marathi_demo import build as marathi_build, find_font

            font_path = find_font(None)
            pdf_bytes = marathi_build(
                {k: str(v) for k, v in values.items() if str(v).strip()},
                font_path,
                keep_fields=not flatten,
            )
        else:
            pdf_bytes = fill_pdf_bytes(values, flatten=flatten)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    except SystemExit as exc:  # defensive: never let a helper kill the function
        raise HTTPException(status_code=500, detail=f"Could not fill PDF: {exc}")
    except Exception as exc:  # pragma: no cover - defensive
        raise HTTPException(status_code=500, detail=f"Could not fill PDF: {exc}")

    filename = "Filled_Form.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Filled-Fields": str(sum(1 for v in values.values() if str(v or "").strip())),
        },
    )


# Serve the UI. Mounted last so /api/* routes above always win.
if STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
