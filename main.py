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
        "python": sys.version.split()[0],
        "base_dir": str(base),
        "native_exists": (base / "native" / "libfribidi.so.0").exists(),
    }

    def trial(label: str) -> None:
        try:
            from PIL import ImageFont

            f_raqm = ImageFont.truetype(
                str(base / "fonts" / "NotoSansDevanagari-Regular.ttf"), 44,
                layout_engine=ImageFont.Layout.RAQM,
            )
            f_basic = ImageFont.truetype(
                str(base / "fonts" / "NotoSansDevanagari-Regular.ttf"), 44,
                layout_engine=ImageFont.Layout.BASIC,
            )
            # RAQM-shaped width for a conjunct word is ~150px at 44px;
            # BASIC (unshaped) is ~179px. Closer to 150 => shaping works.
            info[label] = {
                "raqm_len": round(f_raqm.getlength("विद्यार्थिनी"), 1),
                "basic_len": round(f_basic.getlength("विद्यार्थिनी"), 1),
            }
        except Exception as exc:  # pragma: no cover
            info[label] = f"FAIL {type(exc).__name__}: {exc}"

    lib = base / "native" / "libfribidi.so.0"

    # 1) bare-soname dlopen BEFORE any preload (what Pillow's shim does)
    try:
        ctypes.CDLL("libfribidi.so.0")
        info["bare_dlopen_before"] = "ok"
    except Exception as exc:
        info["bare_dlopen_before"] = f"FAIL {exc}"

    # 2) shaping trial BEFORE preload
    trial("trial_before_preload")

    # 3) preload by path
    try:
        ctypes.CDLL(str(lib), mode=ctypes.RTLD_GLOBAL)
        info["preload_by_path"] = "ok"
    except Exception as exc:
        info["preload_by_path"] = f"FAIL {type(exc).__name__}: {exc}"

    # 4) bare-soname dlopen AFTER preload
    try:
        ctypes.CDLL("libfribidi.so.0")
        info["bare_dlopen_after"] = "ok"
    except Exception as exc:
        info["bare_dlopen_after"] = f"FAIL {exc}"

    # 5) shaping trial AFTER preload
    trial("trial_after_preload")

    # 6) via the app's own _font_at (importing make_marathi_demo runs its preload)
    try:
        import make_marathi_demo as mmd

        f = mmd._font_at(mmd.find_font(None), 44)
        info["via_app_font_at_len"] = round(f.getlength("विद्यार्थिनी"), 1)
        from PIL import features

        info["raqm_feature"] = features.check("raqm")
    except Exception as exc:  # pragma: no cover
        info["via_app_error"] = f"{type(exc).__name__}: {exc}"

    try:
        import PIL

        info["pillow_version"] = PIL.__version__
    except Exception:
        pass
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
