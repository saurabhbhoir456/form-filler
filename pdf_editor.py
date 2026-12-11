"""PDF Editor backend: inspect / render / search / edit arbitrary PDFs.

Everything is processed in memory with PyMuPDF (already a dependency) —
uploaded PDFs are never written to disk. Coordinates are PDF points in
PyMuPDF space (origin top-left, y down), matching ``page.rect`` and
widget rects, and matching what the editor UI displays.

Operations applied by :func:`apply_edits` (all optional):
    annotations: text boxes, freehand strokes, highlights, rectangles,
        ellipses, lines, stamps, redactions (applied permanently)
    fields:      {existing AcroForm field name: new value}
    field_moves: {existing AcroForm field name: [dx, dy] or
                  [dx, dy, dw, dh, primary_page] in PDF points}
    field_deletes: [existing AcroForm field names to remove entirely]
    field_renames: {existing AcroForm field name: new name}
    new_fields:  [{name, page, rect, kind, multiline, options, value}]
                 kind is text | checkbox | choice | radio
    watermark:   diagonal text on all/some pages
    page_order / page_rotations: reorder (incl. duplicates/deletes via
        omission), per-output-page extra rotation in degrees
"""
from __future__ import annotations

import re

import pymupdf

MAX_PAGES = 500
SEARCH_LIMIT = 500


def _open(data: bytes) -> pymupdf.Document:
    if not data:
        raise ValueError("The uploaded file is empty.")
    head = data[:1024]
    if b"%PDF" not in head:
        raise ValueError("That file is not a PDF. Please choose a .pdf file.")
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:  # corrupt / encrypted / unsupported
        raise ValueError(f"Could not open that PDF: {exc}") from exc
    if doc.page_count == 0:
        raise ValueError("That PDF has no pages.")
    if doc.page_count > MAX_PAGES:
        raise ValueError(f"That PDF has too many pages ({doc.page_count}); the limit is {MAX_PAGES}.")
    if getattr(doc, "needs_pass", False):
        raise ValueError("That PDF is password-protected. Remove the password first.")
    return doc


def _rgb(color, default=(0.0, 0.0, 0.0)) -> tuple[float, float, float]:
    """Parse '#rrggbb' / '#rgb' (or pass through a 0-1 tuple) to an RGB tuple."""
    if isinstance(color, (list, tuple)) and len(color) == 3:
        try:
            return tuple(max(0.0, min(1.0, float(c))) for c in color)  # type: ignore[return-value]
        except (TypeError, ValueError):
            return default
    if isinstance(color, str):
        s = color.strip().lstrip("#")
        try:
            if len(s) == 3:
                s = "".join(c * 2 for c in s)
            if len(s) == 6:
                return tuple(int(s[i:i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]
        except ValueError:
            return default
    return default


def _rect(page: pymupdf.Page, rect) -> pymupdf.Rect:
    try:
        x0, y0, x1, y1 = (float(v) for v in rect)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid rectangle: {rect!r}") from exc
    pr = page.rect
    x0, x1 = sorted((max(pr.x0, min(x0, pr.x1)), max(pr.x0, min(x1, pr.x1))))
    y0, y1 = sorted((max(pr.y0, min(y0, pr.y1)), max(pr.y0, min(y1, pr.y1))))
    if x1 - x0 < 1 or y1 - y0 < 1:
        raise ValueError("Rectangle is too small or outside the page.")
    return pymupdf.Rect(x0, y0, x1, y1)


def _page(doc: pymupdf.Document, index) -> pymupdf.Page:
    try:
        index = int(index)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid page number: {index!r}") from exc
    if not 0 <= index < doc.page_count:
        raise ValueError(f"Page {index + 1} is out of range (1-{doc.page_count}).")
    return doc[index]


def _field_value_for_client(widget) -> object:
    v = widget.field_value
    if widget.field_type_string == "CheckBox":
        return v not in (False, None, "", "Off", 0)
    if v is None or v == "Off":
        return ""
    return str(v)


def _color_hex(c) -> str | None:
    if not c:
        return None
    try:
        return "#%02x%02x%02x" % tuple(
            round(max(0.0, min(1.0, float(v))) * 255) for v in list(c)[:3]
        )
    except (TypeError, ValueError):
        return None


def _widget_style(w) -> dict:
    return {
        "font_size": float(getattr(w, "text_fontsize", 0) or 0),
        "text_color": _color_hex(getattr(w, "text_color", None)),
        "border_color": _color_hex(getattr(w, "border_color", None)),
        "fill_color": _color_hex(getattr(w, "fill_color", None)),
    }


def inspect_pdf(data: bytes) -> dict:
    """Page geometry + AcroForm fields of an uploaded PDF (for the editor UI)."""
    doc = _open(data)
    pages = []
    fields = []
    radio_groups: dict[str, dict] = {}
    for pno in range(doc.page_count):
        page = doc[pno]
        pr = page.rect
        pages.append({
            "width": round(pr.width, 2),
            "height": round(pr.height, 2),
            "rotation": int(page.rotation),
        })
        for w in page.widgets():
            name = w.field_name
            if not name:
                continue
            r = w.rect
            rect = [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)]
            ftype = w.field_type_string or "Text"
            if ftype == "RadioButton":
                entry = radio_groups.get(name)
                if entry is None:
                    entry = {
                        "name": name, "page": pno, "rect": rect, "type": ftype,
                        "kind": "radio", "value": _field_value_for_client(w),
                        "options": [], "multiline": False, **_widget_style(w),
                    }
                    radio_groups[name] = entry
                    fields.append(entry)
                state = w.on_state()
                if state and state != "Off" and str(state) not in entry["options"]:
                    entry["options"].append(str(state))
                if entry["value"] in ("", None) and _field_value_for_client(w) not in ("", None):
                    entry["value"] = _field_value_for_client(w)
                continue
            if ftype == "CheckBox":
                kind = "checkbox"
            elif ftype in ("ComboBox", "ListBox"):
                kind = "choice"
            elif ftype == "PushButton":
                kind = "button"
            else:
                kind = "text"
            fontsize = float(getattr(w, "text_fontsize", 0) or 0)
            height = r.height
            multiline = kind == "text" and (
                height >= 36 and (fontsize == 0 or height > fontsize * 1.9)
            )
            options = []
            if kind == "choice" and w.choice_values:
                options = [str(o) for o in w.choice_values]
            fields.append({
                "name": name, "page": pno, "rect": rect, "type": ftype,
                "kind": kind, "value": _field_value_for_client(w),
                "options": options, "multiline": multiline, **_widget_style(w),
            })
    return {"page_count": doc.page_count, "pages": pages, "fields": fields}


def render_page(data: bytes, page_index: int, zoom: float, rotation_delta: int = 0,
                hide_widgets: bool = False) -> bytes:
    """Render one page to PNG bytes at the given zoom (1.0 = 72dpi = 1pt/px).

    With ``hide_widgets`` the page's form-field widgets are removed from
    this throwaway copy before rendering, so their printed appearances are
    not drawn. The editor requests this while its HTML field overlays are
    shown: the overlay input already displays each value, so rendering the
    widget appearance too would draw every filled value twice — and a
    moved field would leave a ghost copy at its original position. Other
    annotations (highlights, sticky notes, ...) still render normally;
    push-button widgets are kept because the editor draws no overlay for
    them. Falls back to excluding all annotations if widget deletion is
    unavailable.
    """
    doc = _open(data)
    page = _page(doc, page_index)
    zoom = max(0.2, min(4.0, float(zoom or 1.0)))
    if rotation_delta:
        page.set_rotation((int(page.rotation) + int(rotation_delta)) % 360)
    annots = True
    if hide_widgets:
        try:
            for w in list(page.widgets()):
                if w.field_type_string != "PushButton":
                    page.delete_widget(w)
        except Exception:
            annots = False
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False, annots=annots)
    return pix.tobytes("png")


def search_pdf(data: bytes, query: str) -> dict:
    q = (query or "").strip()
    if not q:
        raise ValueError("Enter text to search for.")
    if len(q) > 200:
        raise ValueError("Search text is too long (max 200 characters).")
    doc = _open(data)
    matches = []
    for pno in range(doc.page_count):
        try:
            rects = doc[pno].search_for(q)
        except Exception:
            rects = []
        for r in rects:
            matches.append({
                "page": pno,
                "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
            })
            if len(matches) >= SEARCH_LIMIT:
                break
        if len(matches) >= SEARCH_LIMIT:
            break
    return {"query": q, "count": len(matches), "matches": matches}


def _fill_fields(doc: pymupdf.Document, fields: dict) -> None:
    wanted = {str(k): v for k, v in fields.items()}
    matched: set[str] = set()
    for pno in range(doc.page_count):
        for w in doc[pno].widgets():
            if w.field_name not in wanted:
                continue
            raw = wanted[w.field_name]
            ftype = w.field_type_string
            if ftype == "CheckBox":
                w.field_value = raw in (True, 1, "1", "true", "True", "Yes", "yes")
            elif ftype == "RadioButton":
                w.field_value = str(raw) if raw not in (None, "") else False
            elif ftype == "PushButton":
                continue
            else:
                w.field_value = "" if raw is None else str(raw)
            w.update()
            matched.add(w.field_name)
    unknown = sorted(set(wanted) - matched)
    if unknown:
        raise ValueError(f"Unknown form field(s): {', '.join(unknown[:20])}")


def _move_fields(doc: pymupdf.Document, moves: dict) -> None:
    """Move and/or resize existing form-field widgets.

    ``moves`` maps a field name to ``[dx, dy]`` (move only) or
    ``[dx, dy, dw, dh, primary_page]`` (move + resize). Every widget
    carrying that name is shifted by (dx, dy) — radio groups and repeated
    fields move together. The resize (dw, dh) is applied to widgets on
    the primary page (for radio groups the height change is shared
    equally between that page's buttons). Everything is clamped so each
    widget stays fully inside its page with a minimum size.
    """
    wanted: dict[str, tuple[float, float, float, float, int | None]] = {}
    for name, delta in moves.items():
        try:
            vals = [float(v) for v in delta]
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid move for field {name!r}: expected [dx, dy, ...].") from exc
        if len(vals) == 2:
            vals += [0.0, 0.0]
            primary = None
        elif len(vals) == 4:
            primary = None
        elif len(vals) == 5:
            primary = int(vals.pop())
        else:
            raise ValueError(f"Invalid move for field {name!r}: expected 2, 4 or 5 numbers.")
        wanted[str(name)] = (vals[0], vals[1], vals[2], vals[3], primary)
    # Radio buttons on the primary page share the height change equally.
    radio_counts: dict[tuple[str, int], int] = {}
    for pno in range(doc.page_count):
        for w in doc[pno].widgets():
            req = wanted.get(w.field_name)
            if req and w.field_type_string == "RadioButton" and (req[4] is None or req[4] == pno):
                key = (w.field_name, pno)
                radio_counts[key] = radio_counts.get(key, 0) + 1
    matched: set[str] = set()
    for pno in range(doc.page_count):
        page = doc[pno]
        pr = page.rect
        for w in page.widgets():
            if w.field_name not in wanted:
                continue
            dx, dy, dw, dh, primary = wanted[w.field_name]
            r = w.rect
            x0, y0, x1, y1 = r.x0 + dx, r.y0 + dy, r.x1 + dx, r.y1 + dy
            if primary is None or primary == pno:
                if w.field_type_string == "RadioButton":
                    dh = dh / max(1, radio_counts.get((w.field_name, pno), 1))
                x1 += dw
                y1 += dh
            if x1 - x0 < 8:
                x1 = x0 + 8
            if y1 - y0 < 8:
                y1 = y0 + 8
            width, height = x1 - x0, y1 - y0
            x0 = max(pr.x0, min(x0, pr.x1 - width))
            y0 = max(pr.y0, min(y0, pr.y1 - height))
            w.rect = pymupdf.Rect(x0, y0, x0 + width, y0 + height)
            w.update()
            matched.add(w.field_name)
    unknown = sorted(set(wanted) - matched)
    if unknown:
        raise ValueError(f"Unknown form field(s) to move: {', '.join(unknown[:20])}")


_FIELD_NAME_RE = re.compile(r"[A-Za-z0-9_.\-]{1,80}")


def _delete_fields(doc: pymupdf.Document, names: list) -> None:
    """Remove entire fields (all their widgets) from the document.

    Uses ``page.delete_widget`` which also unlinks the field from the
    AcroForm /Fields tree. Unknown names are rejected.
    """
    wanted = {str(n) for n in names}
    if not wanted:
        return
    found: set[str] = set()
    for pno in range(doc.page_count):
        page = doc[pno]
        widgets = [w for w in page.widgets() if w.field_name in wanted]
        for w in widgets:
            found.add(w.field_name)
            page.delete_widget(w)
    unknown = sorted(wanted - found)
    if unknown:
        raise ValueError(f"Unknown form field(s) to delete: {', '.join(unknown[:20])}")


def _rename_fields(doc: pymupdf.Document, renames: dict) -> None:
    """Rename fields by rewriting the /T entry of their field dict.

    Applied before fills/moves/styles so those ops (keyed by the *new*
    names from the editor) find the renamed fields. A field shared by
    several widgets (radio group, repeated field) is renamed once.
    """
    if not isinstance(renames, dict):
        raise ValueError("'field_renames' must be an object mapping old names to new names.")
    wanted = {str(k): str(v) for k, v in renames.items() if str(k) != str(v)}
    if not wanted:
        return
    existing = {
        w.field_name
        for pno in range(doc.page_count)
        for w in doc[pno].widgets()
        if w.field_name
    }
    targets: set[str] = set()
    for old, new in wanted.items():
        if not _FIELD_NAME_RE.fullmatch(new):
            raise ValueError(
                f"Invalid new name {new!r} for field '{old}': "
                "use 1-80 letters, digits, '_', '.' or '-'."
            )
        if new in targets:
            raise ValueError(f"Multiple fields renamed to '{new}'.")
        targets.add(new)
        if new in existing and new not in wanted:
            raise ValueError(f"Cannot rename '{old}' to '{new}': a field with that name already exists.")
    matched: set[str] = set()
    done_xrefs: set[int] = set()
    for pno in range(doc.page_count):
        for w in doc[pno].widgets():
            if w.field_name not in wanted:
                continue
            matched.add(w.field_name)
            # /T lives on the field dict: the widget itself when merged,
            # otherwise its /Parent.
            _t, tv = doc.xref_get_key(w.xref, "T")
            if tv and tv != "null":
                fx = w.xref
            else:
                fx = _field_object_xref(doc, w)
            if fx in done_xrefs:
                continue
            done_xrefs.add(fx)
            doc.xref_set_key(fx, "T", f"({wanted[w.field_name]})")
    unknown = sorted(set(wanted) - matched)
    if unknown:
        raise ValueError(f"Unknown form field(s) to rename: {', '.join(unknown[:20])}")


def _field_object_xref(doc: pymupdf.Document, w) -> int:
    """Xref of the field dictionary owning widget ``w`` (DA lives there)."""
    _t, v = doc.xref_get_key(w.xref, "DA")
    if v and v != "null":
        return w.xref
    _t2, v2 = doc.xref_get_key(w.xref, "Parent")
    m = re.search(r"(\d+)\s+\d+\s+R", v2 or "")
    return int(m.group(1)) if m else w.xref


def _apply_field_styles(doc: pymupdf.Document, styles: dict) -> None:
    """Restyle existing widgets: {name: {font_size, text_color, border_color, fill_color}}.

    A colour key present with value None clears that colour (text falls
    back to black). font_size 0 means auto. Unknown field names are
    rejected, like fills/moves.

    Font size / text colour live in the field's /DA string: the Widget
    property setters are ignored by ``update()`` for existing widgets
    (verified experimentally), so we rewrite /DA directly, then reload
    fresh widgets and ``update()`` them (border/fill + appearance
    regeneration) which preserves the new /DA.
    """
    if not isinstance(styles, dict):
        raise ValueError("'field_styles' must be an object mapping field names to styles.")
    wanted = {str(k): v for k, v in styles.items()}
    # Locate each field's first widget (for its DA + current font/colour).
    first_widget: dict[str, object] = {}
    pages_of: dict[str, list[int]] = {}
    for pno in range(doc.page_count):
        for w in doc[pno].widgets():
            if w.field_name in wanted:
                first_widget.setdefault(w.field_name, w)
                pages_of.setdefault(w.field_name, []).append(pno)
    unknown = sorted(set(wanted) - set(first_widget))
    if unknown:
        raise ValueError(f"Unknown form field(s) to restyle: {', '.join(unknown[:20])}")
    for name, st in wanted.items():
        if not isinstance(st, dict):
            raise ValueError(f"Style for field {name!r} must be an object.")
        w0 = first_widget[name]
        if "font_size" in st or "text_color" in st:
            try:
                fontsize = (
                    max(0.0, min(72.0, float(st["font_size"])))
                    if st.get("font_size") is not None
                    else float(getattr(w0, "text_fontsize", 0) or 0)
                )
                if "text_color" in st and st["text_color"]:
                    rgb = _rgb(st["text_color"])
                elif "text_color" in st:
                    rgb = (0.0, 0.0, 0.0)
                else:
                    cur = getattr(w0, "text_color", None) or (0.0, 0.0, 0.0)
                    rgb = tuple(float(c) for c in list(cur)[:3])
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Invalid style for field {name!r}: {exc}") from exc
            font_name = str(getattr(w0, "text_font", "") or "Helv").lstrip("/")
            da = f"({font_name} {fontsize:g} Tf {rgb[0]:g} {rgb[1]:g} {rgb[2]:g} rg)"
            doc.xref_set_key(_field_object_xref(doc, w0), "DA", da)
        if "border_color" in st or "fill_color" in st:
            for pno in dict.fromkeys(pages_of[name]):
                for w in doc[pno].widgets():
                    if w.field_name != name:
                        continue
                    try:
                        if "border_color" in st:
                            w.border_color = _rgb(st["border_color"]) if st["border_color"] else None
                        if "fill_color" in st:
                            w.fill_color = _rgb(st["fill_color"]) if st["fill_color"] else None
                    except (TypeError, ValueError) as exc:
                        raise ValueError(f"Invalid style for field {name!r}: {exc}") from exc
                    w.update()
        elif "font_size" in st or "text_color" in st:
            # Regenerate appearances so viewers show the new DA immediately.
            for pno in dict.fromkeys(pages_of[name]):
                for w in doc[pno].widgets():
                    if w.field_name == name:
                        w.update()


def _preset_widget_style(w, nf: dict) -> None:
    """Apply an editor-chosen style to a freshly created widget (pre-add)."""
    try:
        if nf.get("font_size"):
            w.text_fontsize = max(0.0, min(72.0, float(nf["font_size"])))
        if nf.get("text_color"):
            w.text_color = _rgb(nf["text_color"])
        if nf.get("border_color"):
            w.border_color = _rgb(nf["border_color"])
        if nf.get("fill_color"):
            w.fill_color = _rgb(nf["fill_color"])
    except (TypeError, ValueError):
        pass  # style is cosmetic; ignore malformed values on creation


def _add_fields(doc: pymupdf.Document, new_fields: list) -> None:
    """Create new AcroForm fields placed by the user in the editor.

    Each entry: {name, page, rect, kind, multiline, options, value} with
    kind text | checkbox | choice | radio. Widgets are configured
    *before* ``page.add_widget`` and deliberately not ``update()``-ed
    afterwards (PyMuPDF 2.x resets flags/choices/fontsize on update for
    freshly created widgets — verified experimentally). Radio groups
    link via ``rb_parent`` to the first button's annotation xref, with
    each button's export value preset as its ``field_value``.
    """
    if not isinstance(new_fields, list):
        raise ValueError("'new_fields' must be a list.")
    existing = {
        w.field_name
        for pno in range(doc.page_count)
        for w in doc[pno].widgets()
        if w.field_name
    }
    seen: set[str] = set()
    for nf in new_fields:
        if not isinstance(nf, dict):
            raise ValueError("Each new field must be an object.")
        name = str(nf.get("name") or "").strip()
        if not _FIELD_NAME_RE.fullmatch(name):
            raise ValueError(
                f"Invalid new field name {name!r}: use 1-80 letters, digits, '_', '.' or '-'."
            )
        if name in existing or name in seen:
            raise ValueError(f"A form field named '{name}' already exists in this PDF.")
        seen.add(name)
        page = _page(doc, nf.get("page"))
        rect = _rect(page, nf.get("rect"))
        if rect.width < 10 or rect.height < 10:
            raise ValueError(f"New field '{name}' is too small (at least 10x10 points).")
        kind = str(nf.get("kind") or "text")
        value = nf.get("value")
        options = [
            str(o).strip() for o in (nf.get("options") or []) if str(o).strip()
        ]
        w = pymupdf.Widget()
        w.field_name = name
        w.rect = rect
        if kind == "text":
            w.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
            if nf.get("multiline"):
                w.field_flags |= pymupdf.PDF_TX_FIELD_IS_MULTILINE
            if rect.height < 40:
                w.text_fontsize = max(6.0, min(14.0, rect.height * 0.65))
            else:
                w.text_fontsize = 11.0
            w.field_value = "" if value is None else str(value)
            _preset_widget_style(w, nf)
            page.add_widget(w)
        elif kind == "checkbox":
            w.field_type = pymupdf.PDF_WIDGET_TYPE_CHECKBOX
            w.field_value = value in (True, 1, "1", "true", "True", "Yes", "yes")
            _preset_widget_style(w, nf)
            page.add_widget(w)
        elif kind == "choice":
            if not options:
                options = ["Option 1"]
            w.field_type = pymupdf.PDF_WIDGET_TYPE_COMBOBOX
            w.choice_values = options
            w.field_value = "" if value is None else str(value)
            _preset_widget_style(w, nf)
            page.add_widget(w)
        elif kind == "radio":
            if not options:
                options = ["Option 1", "Option 2"]
            row_h = rect.height / len(options)
            first_xref = None
            for i, opt in enumerate(options):
                rw = pymupdf.Widget()
                rw.field_name = name
                rw.rect = pymupdf.Rect(
                    rect.x0, rect.y0 + i * row_h, rect.x1, rect.y0 + (i + 1) * row_h
                )
                rw.field_type = pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON
                rw.field_value = opt
                _preset_widget_style(rw, nf)
                if first_xref is not None:
                    rw.rb_parent = first_xref
                page.add_widget(rw)
                if first_xref is None:
                    first_xref = rw.xref
            # Preselect the requested option (creation presets each button's
            # export value; selection itself goes through the normal fill path).
            if value is not None and str(value) in options:
                for existing_w in page.widgets():
                    if existing_w.field_name == name and existing_w.on_state() == str(value):
                        existing_w.field_value = str(value)
                        existing_w.update()
                        break
        else:
            raise ValueError(f"Unknown new field kind for '{name}': {kind!r}")


def _apply_annotations(doc: pymupdf.Document, annots: list) -> None:
    # Redactions first so later annotations sit on top of the cleaned page.
    redact_pages: set[int] = set()
    for a in annots:
        if not isinstance(a, dict) or a.get("type") != "redact":
            continue
        page = _page(doc, a.get("page"))
        page.add_redact_annot(_rect(page, a.get("rect")), fill=(1, 1, 1), cross_out=False)
        redact_pages.add(page.number)
    for pno in redact_pages:
        doc[pno].apply_redactions()

    for a in annots:
        if not isinstance(a, dict):
            continue
        kind = a.get("type")
        if kind == "redact":
            continue
        page = _page(doc, a.get("page"))
        color = _rgb(a.get("color"), (0.13, 0.29, 0.84))
        try:
            width = max(0.5, min(24.0, float(a.get("width", 2))))
        except (TypeError, ValueError):
            width = 2.0
        if kind == "text":
            text = str(a.get("text") or "")
            if not text.strip():
                continue
            try:
                fontsize = max(4.0, min(200.0, float(a.get("font_size", 14))))
            except (TypeError, ValueError):
                fontsize = 14.0
            # Base-14 Helvetica: Latin text. (Devanagari and other complex
            # scripts are not shaped by this font; use the Form Filler tab.)
            page.insert_textbox(
                _rect(page, a.get("rect")), text,
                fontsize=fontsize, fontname="helv", color=color,
            )
        elif kind == "draw":
            pts = []
            for p in a.get("points") or []:
                try:
                    pts.append(pymupdf.Point(float(p[0]), float(p[1])))
                except (TypeError, ValueError, IndexError):
                    continue
            if len(pts) < 2:
                continue
            shape = page.new_shape()
            shape.draw_polyline(pts)
            shape.finish(color=color, width=width, closePath=False)
            shape.commit()
        elif kind == "line":
            pts = a.get("points") or []
            if len(pts) < 2:
                continue
            p1 = pymupdf.Point(float(pts[0][0]), float(pts[0][1]))
            p2 = pymupdf.Point(float(pts[1][0]), float(pts[1][1]))
            shape = page.new_shape()
            shape.draw_line(p1, p2)
            shape.finish(color=color, width=width)
            shape.commit()
        elif kind == "highlight":
            annot = page.add_highlight_annot(_rect(page, a.get("rect")))
            annot.set_colors(stroke=color)
            annot.update()
        elif kind == "rect":
            annot = page.add_rect_annot(_rect(page, a.get("rect")))
            annot.set_border(width=width)
            fill = a.get("fill")
            annot.set_colors(stroke=color, fill=_rgb(fill) if fill else None)
            annot.update()
        elif kind == "ellipse":
            fill = a.get("fill")
            shape = page.new_shape()
            shape.draw_oval(_rect(page, a.get("rect")))
            shape.finish(color=color, width=width, fill=_rgb(fill) if fill else None)
            shape.commit()
        elif kind == "stamp":
            text = str(a.get("text") or "").strip()
            if not text:
                continue
            try:
                fontsize = max(6.0, min(120.0, float(a.get("font_size", 20))))
            except (TypeError, ValueError):
                fontsize = 20.0
            # PyMuPDF 2.x: border_color on FreeText requires richtext=True.
            annot = page.add_freetext_annot(
                _rect(page, a.get("rect")), text,
                fontsize=fontsize, text_color=color,
                border_color=color, border_width=2,
                align=pymupdf.TEXT_ALIGN_CENTER, rotate=-18, richtext=True,
            )
            annot.update()
        else:
            raise ValueError(f"Unknown annotation type: {kind!r}")


def _apply_watermark(doc: pymupdf.Document, wm: dict) -> None:
    text = str(wm.get("text") or "").strip()
    if not text:
        return
    color = _rgb(wm.get("color"), (0.6, 0.65, 0.75))
    try:
        fontsize = max(12.0, min(200.0, float(wm.get("font_size", 64))))
    except (TypeError, ValueError):
        fontsize = 64.0
    try:
        rotation = float(wm.get("rotation", -35))
    except (TypeError, ValueError):
        rotation = -35.0
    pages = wm.get("pages", "all")
    if pages in (None, "all"):
        targets = list(range(doc.page_count))
    else:
        targets = [_page(doc, p).number for p in pages]
    for pno in targets:
        page = doc[pno]
        pr = page.rect
        center = pymupdf.Point(pr.x0 + pr.width / 2, pr.y0 + pr.height / 2)
        tw = pymupdf.get_text_length(text, fontname="helv", fontsize=fontsize)
        pos = pymupdf.Point(center.x - tw / 2, center.y)
        page.insert_text(
            pos, text, fontsize=fontsize, fontname="helv", color=color,
            morph=(center, pymupdf.Matrix(rotation)),
        )


def _capture_acroform(doc: pymupdf.Document):
    """Snapshot the AcroForm dict (kind, text) before a select() rebuild."""
    try:
        cat = doc.pdf_catalog()
        t, v = doc.xref_get_key(cat, "AcroForm")
        if t == "xref":
            return ("xref", doc.xref_object(int(v.split()[0])))
        if t == "dict":
            return ("inline", v)
    except Exception:
        pass
    return (None, "")


def _rebuild_acroform(doc: pymupdf.Document, saved) -> None:
    """Restore catalog /AcroForm with /Fields rebuilt from live widgets.

    ``doc.select()`` drops /AcroForm entirely (verified: even an identity
    select leaves pypdf get_fields() empty), so after any genuine page
    reorder we recreate the dictionary — preserving the original dict
    text (DA/DR/NeedAppearances) with only /Fields replaced by the
    top-level field objects of the surviving widgets.
    """
    top_fields: list[int] = []
    seen: set[int] = set()
    for pno in range(doc.page_count):
        for w in doc[pno].widgets():
            if not w.field_name:
                continue
            fx = _field_object_xref(doc, w)
            if fx in seen:
                continue
            seen.add(fx)
            _t, pv = doc.xref_get_key(fx, "Parent")
            if not pv or pv == "null":
                top_fields.append(fx)
    if not top_fields:
        return
    fields_str = "[" + " ".join(f"{x} 0 R" for x in top_fields) + "]"
    kind, text = saved
    new_text = text or ""
    if new_text:
        replaced, n = re.subn(r"/Fields\s*\[[^\]]*\]", f"/Fields{fields_str}", new_text, count=1)
        if n:
            new_text = replaced
        elif "<<" in new_text:
            new_text = new_text.replace("<<", f"<< /Fields{fields_str}", 1)
        else:
            new_text = f"<< /Fields{fields_str} >>"
    else:
        new_text = f"<< /Fields{fields_str} >>"
    cat = doc.pdf_catalog()
    if kind == "inline":
        doc.xref_set_key(cat, "AcroForm", new_text)
    else:
        nx = doc.get_new_xref()
        doc.update_object(nx, new_text)
        doc.xref_set_key(cat, "AcroForm", f"{nx} 0 R")


def apply_edits(data: bytes, ops: dict) -> bytes:
    """Apply editor operations and return the edited PDF as bytes."""
    if not isinstance(ops, dict):
        raise ValueError("Editor operations must be a JSON object.")
    doc = _open(data)
    orig_rotations = [int(doc[i].rotation) for i in range(doc.page_count)]

    field_deletes = ops.get("field_deletes") or []
    if field_deletes:
        if not isinstance(field_deletes, list):
            raise ValueError("'field_deletes' must be a list of field names.")
        _delete_fields(doc, field_deletes)

    field_renames = ops.get("field_renames") or {}
    if field_renames:
        _rename_fields(doc, field_renames)

    fields = ops.get("fields") or {}
    if fields:
        if not isinstance(fields, dict):
            raise ValueError("'fields' must be an object mapping field names to values.")
        _fill_fields(doc, fields)

    field_moves = ops.get("field_moves") or {}
    if field_moves:
        if not isinstance(field_moves, dict):
            raise ValueError("'field_moves' must be an object mapping field names to [dx, dy, ...].")
        _move_fields(doc, field_moves)

    field_styles = ops.get("field_styles") or {}
    if field_styles:
        _apply_field_styles(doc, field_styles)

    new_fields = ops.get("new_fields") or []
    if new_fields:
        _add_fields(doc, new_fields)

    annots = ops.get("annotations") or []
    if annots:
        if not isinstance(annots, list):
            raise ValueError("'annotations' must be a list.")
        _apply_annotations(doc, annots)

    wm = ops.get("watermark")
    if wm:
        _apply_watermark(doc, wm)

    order = ops.get("page_order")
    if order is not None:
        if not isinstance(order, list) or not order:
            raise ValueError("'page_order' must be a non-empty list of page numbers.")
        clean_order = []
        for idx in order:
            clean_order.append(_page(doc, idx).number)
        rotations = ops.get("page_rotations") or []

        def _apply_rotations():
            for out_i, orig in enumerate(clean_order):
                delta = rotations[out_i] if out_i < len(rotations) else 0
                try:
                    delta = int(delta) % 360
                except (TypeError, ValueError):
                    delta = 0
                if delta:
                    doc[out_i].set_rotation((orig_rotations[orig] + delta) % 360)

        if clean_order == list(range(doc.page_count)):
            # Identity order: skip select() entirely — it would drop the
            # AcroForm /Fields tree even though nothing moves.
            _apply_rotations()
        else:
            saved_acroform = _capture_acroform(doc)
            # Duplicated pages must be real copies, not references to the same
            # page object: otherwise rotations (and edits) bleed between copies.
            # fullcopy_page appends an independent copy (annotations and filled
            # field values included) which we then select in place of repeats.
            seen: dict[int, int] = {}
            mapped_order = []
            next_copy = doc.page_count
            for orig in clean_order:
                occurrence = seen.get(orig, 0)
                seen[orig] = occurrence + 1
                if occurrence == 0:
                    mapped_order.append(orig)
                else:
                    doc.fullcopy_page(orig)
                    mapped_order.append(next_copy)
                    next_copy += 1
            doc.select(mapped_order)
            _rebuild_acroform(doc, saved_acroform)
            _apply_rotations()

    return doc.tobytes(deflate=True)


def merge_pdfs(first: bytes, second: bytes) -> bytes:
    """Append every page of ``second`` to ``first`` (duplicate field names in
    the appended file are renamed so both copies stay fillable)."""
    doc1 = _open(first)
    doc2 = _open(second)
    doc1.insert_pdf(doc2, join_duplicates=1)
    if doc1.page_count > MAX_PAGES:
        raise ValueError(f"The merged PDF would have too many pages (limit {MAX_PAGES}).")
    return doc1.tobytes(deflate=True)
