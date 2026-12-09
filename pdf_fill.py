"""Core logic for filling Perfect_Editable_Form1_fixed.pdf from schema.json values.

Shared by the web server (main.py) and the command-line tool (fill_pdf.py).
The active template is the *_fixed.pdf produced by fix_field_boxes.py
(boxes re-aligned to the printed baselines, heights/sizes normalised);
Perfect_Editable_Form1.pdf is the untouched original.
"""
from __future__ import annotations

import io
import json
import sys
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject


def _base_dir() -> Path:
    """Folder holding schema.json / template PDF / static/.

    When frozen by PyInstaller (Windows .exe), ``__file__`` lives in the
    bundle extraction dir (``sys._MEIPASS``), where the data files are
    placed by the spec's ``datas=``. In dev it is simply this file's folder.
    """
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass)
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


BASE_DIR = _base_dir()
SCHEMA_PATH = BASE_DIR / "schema.json"
PDF_PATH = BASE_DIR / "Perfect_Editable_Form1_fixed.pdf"


def load_schema() -> dict:
    """Load schema.json, correcting each field's page number from the PDF itself.

    schema.json has ``page: null`` for some fields; the AcroForm widget
    annotations in the PDF know the real page, so we read it from there.
    Falls back to the ``p<N>_`` prefix (or the schema value) if needed.
    """
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    actual_pages = _actual_field_pages()

    for field in schema.get("fields", []):
        name = field["name"]
        if name in actual_pages:
            field["page"] = actual_pages[name]
        elif not field.get("page"):
            prefix = name.split("_", 1)[0]  # e.g. "p3" in "p3_name"
            field["page"] = int(prefix[1:]) if prefix[1:].isdigit() else None

    schema["pdf_path"] = schema.get("path", PDF_PATH.name)
    schema["field_count"] = len(schema.get("fields", []))
    return schema


def _actual_field_pages() -> dict[str, int]:
    """Map AcroForm field name -> 1-based page number, from widget annotations."""
    pages: dict[str, int] = {}
    if not PDF_PATH.exists():
        return pages
    reader = PdfReader(str(PDF_PATH))
    for index, page in enumerate(reader.pages, start=1):
        annots = page.get("/Annots")
        if not annots:
            continue
        for ref in annots:
            widget = ref.get_object()
            name = widget.get("/T")
            if name is None and widget.get("/Parent") is not None:
                name = widget["/Parent"].get_object().get("/T")
            if name:
                pages[str(name)] = index
    return pages


def known_field_names() -> set[str]:
    return {f["name"] for f in load_schema().get("fields", [])}


def fill_pdf_bytes(values: dict, flatten: bool = False) -> bytes:
    """Return the filled PDF as bytes.

    ``values`` maps PDF field name -> text value. Unknown names are ignored
    and empty values are skipped (they leave the field blank in the PDF).

    flatten=False (default): values stay in editable form fields and the
    opening viewer regenerates appearances (NeedAppearances), so the filled
    PDF remains editable. flatten=True: values are baked into the page
    content and the form widgets are removed (best for printing/sharing).
    """
    if not PDF_PATH.exists():
        raise FileNotFoundError(f"Template PDF not found: {PDF_PATH}")

    known = known_field_names()
    clean = {
        str(k): str(v).strip()
        for k, v in (values or {}).items()
        if str(k) in known and v is not None and str(v).strip() != ""
    }

    reader = PdfReader(str(PDF_PATH))
    writer = PdfWriter()
    writer.append(reader)

    if clean:
        writer.update_page_form_field_values(
            None, clean, auto_regenerate=False, flatten=flatten
        )
    if flatten and clean:
        # Values are now baked into page content; drop the widgets and the
        # orphaned AcroForm dictionary so viewers/readers see a clean,
        # field-less PDF (leaving /Fields behind breaks some readers).
        writer.remove_annotations(subtypes="/Widget")
        try:
            root = writer._root_object  # pypdf internal, guarded
            if root is not None and "/AcroForm" in root:
                del root[NameObject("/AcroForm")]
        except Exception:
            pass
    else:
        # Let viewers (re)draw the field appearances from the values we set.
        writer.set_need_appearances_writer(True)

    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def fill_pdf_file(values: dict, output_path: str | Path, flatten: bool = False) -> Path:
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(fill_pdf_bytes(values, flatten=flatten))
    return out
