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

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from pdf_editor import apply_edits, inspect_pdf, merge_pdfs, render_page, search_pdf
from pdf_fill import BASE_DIR, PDF_PATH, fill_pdf_bytes, known_field_names, load_schema

app = FastAPI(title="Filled Form PDF Generator", version="1.0.0")

STATIC_DIR = BASE_DIR / "static"
MAX_PDF_BYTES = 25 * 1024 * 1024  # 25 MB upload cap for the PDF Editor


async def _read_pdf_upload(file: UploadFile) -> bytes:
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")
    if len(data) > MAX_PDF_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"PDF is too large ({len(data) / 1024 / 1024:.1f} MB). "
            f"The limit is {MAX_PDF_BYTES // 1024 // 1024} MB.",
        )
    return data


def _editor_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    return HTTPException(status_code=500, detail=f"PDF editor error: {exc}")


@app.get("/api/health")
def health() -> dict:
    schema = load_schema()
    return {
        "status": "ok",
        "template_pdf": schema.get("pdf_path"),
        "field_count": schema.get("field_count"),
        "pdf_editor": True,
        "max_upload_mb": MAX_PDF_BYTES // 1024 // 1024,
    }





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


# ---------------------------------------------------------------------------
# PDF Editor: upload any PDF (in memory only, nothing stored on disk),
# inspect pages/fields, render pages, search, and apply edits.
# ---------------------------------------------------------------------------

@app.get("/api/editor/template")
def editor_template() -> Response:
    """The Form Filler template PDF, so it can be opened in the editor."""
    if not PDF_PATH.exists():
        raise HTTPException(status_code=404, detail=f"Template PDF not found: {PDF_PATH}")
    return Response(
        content=PDF_PATH.read_bytes(),
        media_type="application/pdf",
        headers={"Content-Disposition": 'inline; filename="Perfect_Editable_Form1_fixed.pdf"'},
    )


@app.post("/api/editor/inspect")
async def editor_inspect(file: UploadFile = File(...)) -> dict:
    data = await _read_pdf_upload(file)
    try:
        return await run_in_threadpool(inspect_pdf, data)
    except Exception as exc:  # ValueError -> 400, anything else -> 500
        raise _editor_http_error(exc) from exc


@app.post("/api/editor/render")
async def editor_render(
    file: UploadFile = File(...),
    page: int = Form(...),
    zoom: float = Form(1.0),
    hide_widgets: int = Form(0),
) -> Response:
    data = await _read_pdf_upload(file)
    try:
        png = await run_in_threadpool(render_page, data, page, zoom, 0, bool(hide_widgets))
    except Exception as exc:
        raise _editor_http_error(exc) from exc
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "no-store"})


@app.post("/api/editor/search")
async def editor_search(
    file: UploadFile = File(...),
    query: str = Form(...),
) -> dict:
    data = await _read_pdf_upload(file)
    try:
        return await run_in_threadpool(search_pdf, data, query)
    except Exception as exc:
        raise _editor_http_error(exc) from exc


@app.post("/api/editor/apply")
async def editor_apply(
    file: UploadFile = File(...),
    operations: str = Form(...),
) -> Response:
    data = await _read_pdf_upload(file)
    try:
        ops = json.loads(operations)
    except Exception:
        raise HTTPException(status_code=400, detail="'operations' must be valid JSON.")
    try:
        pdf_bytes = await run_in_threadpool(apply_edits, data, ops)
    except Exception as exc:
        raise _editor_http_error(exc) from exc
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="edited.pdf"'},
    )


@app.post("/api/editor/merge")
async def editor_merge(
    file: UploadFile = File(...),
    extra: UploadFile = File(...),
) -> Response:
    first = await _read_pdf_upload(file)
    second = await _read_pdf_upload(extra)
    try:
        pdf_bytes = await run_in_threadpool(merge_pdfs, first, second)
    except Exception as exc:
        raise _editor_http_error(exc) from exc
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="merged.pdf"'},
    )


# Serve the UI. Mounted last so /api/* routes above always win.
if STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
