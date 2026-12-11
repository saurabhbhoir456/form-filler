# Form Filler — fill `Perfect_Editable_Form1_fixed.pdf` from `schema.json`

A small web app: the UI is generated from `schema.json` (the 59 form fields of
`Perfect_Editable_Form1_fixed.pdf`, grouped by PDF page). You type the data once,
then download (or preview) the completed PDF with every field filled in.

## Run it

```powershell
pip install -r requirements.txt
python main.py
```

Then open **http://127.0.0.1:8000** in your browser.
(Equivalently: `uvicorn main:app --reload --port 8000`)

No build step and no internet needed at runtime — the UI is plain
HTML/CSS/JS served by FastAPI, and PDFs are filled locally with `pypdf`.

## Windows app (.exe + installer)

`build_windows.bat` (or `build_windows.ps1`) builds everything with
PyInstaller + Inno Setup (`winget install JRSoftware.InnoSetup` once):

```powershell
.\build_windows.bat        # or: powershell -ExecutionPolicy Bypass -File .\build_windows.ps1
```

Outputs in `dist\`:

| File | Purpose |
|---|---|
| `FormFiller-Setup.exe` | **Installer (share this)** — per-user install, Start Menu + optional Desktop shortcut, uninstaller in Settings → Apps |
| `FormFiller-Tray.exe` / `FormFiller-Tray\` | Windowed tray build (single file / folder): no console, tray icon with Open/Quit, browser auto-opens at http://127.0.0.1:8000 |
| `FormFiller-Windows.zip` | Zipped tray folder (portable) |
| `FormFiller.exe` / `FormFiller\` | Console builds (black window shows the URL; debugging) |

The installer/tray builds use `windows_tray_launcher.py` (single-instance,
port auto-selection); custom icon in `assets\` (`make_icon.py` regenerates
it). End-user instructions ship as `WINDOWS_README.txt`. Rebuild requires
Python 3.10+; recipients need nothing installed.

## Using the UI

- **Fields are grouped by PDF page** (Page 1, 2, 3, 4, 6, 7, 8) with a page
  navigator on the left and a live “n of 59 filled” progress count.
- **Auto-fill repeated fields** (on by default): applicant name, father's
  name, address, mobile, email, date of birth, Aadhaar, blood group, age and
  the signing date appear on several pages — typing them in any one place
  copies them to the others. Turn the toggle off to edit each field
  independently.
- **Date fields** (DOB, challan date, form dates) use a date picker and are
  written into the PDF as `DD/MM/YYYY`.
- **Validation**: emails, mobile numbers (10 digits) and Aadhaar (12 digits)
  are checked inline before generation.
- **Drafts**: entries are saved automatically in your browser. Use
  **Save JSON / Load JSON** to keep or share a filled-in dataset as a file,
  **Demo data** to test the mapping with fake values, and **Clear all** to start over.
- **Import PDF**: fill the form from a previously filled PDF (matching
  field names; only non-empty values are imported) instead of retyping.
- **Any template**: **Use a different PDF template…** (sidebar) loads any
  PDF with form fields and builds the fill form from its fields — pair it
  with the editor's *Add field* to design your own forms. Download writes
  values into a copy of that PDF (fields stay editable).
- **Download filled PDF** downloads the result (named after the applicant).
  **Preview filled PDF** opens it in a new browser tab.
  Tick **Flatten PDF on download** to bake the values into the pages and
  remove the form fields (recommended if you will print/share the file);
  leave it off to keep the PDF fields editable.

## PDF Editor (separate page)

**▦ PDF Editor ↗** in the header opens the editor as a separate page
(`/editor.html`) in a new browser tab: all options live in its left
sidebar (File, Editing tools, Add form field, Search & view, Output),
the **Pages** panel (thumbnails + page actions) in a right-hand
sidebar, and the canvas between them. Both sidebars can be collapsed
(Hide buttons / edge tabs) and resized by dragging their inner edge
(double-click resets the width); widths and collapsed state persist
between visits. Pages are shown in one continuous scroll (images lazy-load
as you scroll); the editor supports **undo/redo** (Ctrl+Z / Ctrl+Shift+Z),
**keyboard shortcuts** (V/T/D/H/R/L/S/E tools, arrows nudge, +/− zoom,
0 fit-width, 9 fit-page — full list in the sidebar help), a floating
**canvas zoom toolbar**, pointer-anchored Ctrl+wheel/pinch zoom, and
double-click-to-zoom on the canvas, an
**autosaved session** it offers to resume on your next visit, snap-to-guide
alignment while dragging, and a **Field properties** panel (rename added
fields, font size, text/border colours, page alignment buttons, duplicate).
**Print preview** (Output sidebar) bakes your edits and shows every page
exactly as it will print before sending it to the printer — opening at
the page you're currently viewing.
**Changes flow back**: your field values are published back to the Form
Filler tab continuously as you edit (via the autosaved session — no
download needed), and Download edited PDF (or the ← Form Filler link)
also saves the edited PDF itself — if you moved/resized/added fields or
reordered pages,
the edited PDF itself is loaded there as the template, so the next
Download keeps your layout. It edits *any* PDF,
not just the template — open one with **Open PDF**, drag & drop it
anywhere in the page, click **Open template form**, or open the PDF you
last generated in the Form Filler (**Open last filled PDF** — handed
over via IndexedDB, so it works across tabs). Pages are rendered by the
server (PyMuPDF), and **Download edited PDF** bakes all your edits into
a new PDF. Uploads are processed in memory only — nothing is stored on
disk (max 25 MB / 500 pages).

- **Text boxes** — pick **Text box**, click the page, type. Drag the
  box's **⠿ grip** to move it anywhere, drag its corner to resize,
  click **✕** (or press Delete) to remove it.
- **Annotate** — freehand **Draw**, drag-rectangle **Highlight**,
  **Rectangle** and **Line** outlines, and a rotated **Stamp**
  (custom stamp text + colour/font-size/line-width controls).
- **Form fields** — the PDF's own AcroForm fields are drawn as dashed
  boxes exactly over their printed positions; click and fill them
  (text, multiline, checkbox, dropdowns and radio groups) and the
  values are written into the downloaded PDF. Drag a field's ⠿ grip to
  **move the field itself**, and its corner handle to **resize** it
  (solid amber border = moved/resized; **Reset field positions**
  restores the originals) — the new widget position and size are baked
  into the downloaded PDF, clamped to the page. Use **Add form field**
  (sidebar) to create brand-new text (single/multi-line), checkbox,
  dropdown or radio-group fields right on the page (violet border):
  move, resize, rename (double-click the grip), delete (✕) and fill
  them like native fields.
- **Search & redact** — search the page text layer, jump between
  matches (↑/↓), drag a **Redact** rectangle, or **Redact all matches**
  at once. Redaction is permanent: the underlying text is removed from
  the downloaded file. (Scanned/image-only PDFs like the template have
  no text layer, so search finds nothing in them until OCR'd.)
- **Page manager** — drag page thumbnails to reorder; rotate (⟳),
  duplicate and delete pages; **Merge another PDF** appends a second
  file; **Download ticked pages as PDF** extracts just the ticked
  pages. Optionally add a diagonal **watermark** (e.g. DRAFT) to every
  page of the downloaded file.

Text boxes are drawn with the built-in Helvetica font, so typed text is
Latin-script; for Devanagari/Marathi entries use the Form Filler tab
(whose shaped-font path handles them) and then open the result in the
editor if you need further annotation.

## Command line (no UI)

```powershell
python fill_pdf.py --input data.json --output Filled_Form.pdf
python fill_pdf.py --input data.json --output Filled_Form.pdf --flatten
```

`data.json` maps PDF field names to values — see `data.example.json`.
Dates in JSON are written as-is, so use `DD/MM/YYYY` there.

## API

| Endpoint | Description |
|---|---|
| `GET /api/schema` | `schema.json` fields, with page numbers corrected from the PDF itself (some are `null` in `schema.json`) |
| `GET /api/health` | `{"status": "ok", "template_pdf": ..., "field_count": 59}` |
| `POST /api/fill` | Body `{"values": {"p1_applicant_name": "…"}, "flatten": false}` → filled PDF download. Unknown field names return `400`. A flat `{"field": "value"}` body also works. |
| `POST /api/editor/inspect` | Multipart `file` (PDF, ≤25 MB) → `{page_count, pages: [{width, height, rotation}], fields: [{name, page, rect, kind, value, options, multiline}]}` in PDF points |
| `POST /api/editor/render` | Multipart `file` + `page` (0-based) + `zoom` → page PNG. Optional `hide_widgets=1` leaves form-field appearances out of the image (the editor uses this while its field overlays are shown, so filled values aren't drawn twice) |
| `POST /api/editor/search` | Multipart `file` + `query` → `{count, matches: [{page, rect}]}` (max 500) |
| `POST /api/editor/apply` | Multipart `file` + `operations` (JSON: `annotations`, `fields`, `field_moves` (move/resize), `new_fields`, `watermark`, `page_order`, `page_rotations`) → edited PDF download |
| `POST /api/editor/merge` | Multipart `file` + `extra` (two PDFs) → merged PDF download |
| `GET /api/editor/template` | The template PDF bytes, for opening in the editor |

## Marathi demo PDF

`Demo_Marathi_Filled_Form.pdf` is `Perfect_Editable_Form1_fixed.pdf` filled with
Marathi data (`data.marathi.json`). The template's Helvetica font has no
Devanagari glyphs, so `make_marathi_demo.py` stores the Marathi values in the
form fields and stamps properly shaped Marathi text (Pillow + raqm, Nirmala
font) over each box. Regenerate anytime with:

```powershell
pip install pymupdf pillow
python make_marathi_demo.py                 # uniform 11pt filled text
python make_marathi_demo.py --font-size 12  # larger/smaller uniform size
```

Filled values use one uniform font size (default 11pt) in every box; text
wraps onto a second line in tall boxes, and only shrinks for long values in
short single-line boxes (e.g. the full address on pages 2/6/7).

**Alignment:** the template's widget boxes were re-aligned to the printed
baselines by `fix_field_boxes.py` (which writes
`Perfect_Editable_Form1_fixed.pdf` — vertical shifts onto the printed lines,
single-line heights normalised to ≥17pt so glyphs don't clip, a few cramped
boxes widened, and all fields set to explicit Helvetica 10 instead of the
mixed 10/auto sizes). Run `python fix_field_boxes.py --check` to preview the
adjustments; re-run it after any template change. Each Marathi stamp also
knocks out the printed dotted leader behind its glyphs (a feathered patch in
the surrounding paper colour sampled from the template scan), so dots no
longer show through between letters. Long inline values (p6/p7 address)
still shrink to fit their narrow single-line blanks — those printed blanks
genuinely end where the box ends, so only a redesigned template (not a wider
box) could keep them full-size.

Note: the demo PDF's widget annotations are removed (the Marathi values are
kept in the form data), so it prints cleanly in every viewer — including
Edge/Chrome, which otherwise regenerates field text at print time and
overlays it on the stamps. There are no editable boxes in this demo file;
regenerate it from `data.marathi.json` to change the values.

For an **editable** Marathi demo (form fields kept), generate
`Demo_Marathi_Editable_Fields.pdf` instead:

```powershell
python make_marathi_demo.py --keep-fields
```

All 59 fields remain editable with their Marathi values; each field's
appearance is the shaped Marathi stamp, the Nirmala font is embedded in the
AcroForm (`/DR` + `/DA` at the same uniform size), and `NeedAppearances` is
off — so it displays and prints correctly as-is. Caveat: if you *re-edit* a
field's text inside a viewer, that viewer regenerates its appearance using
the embedded font; shaping quality then depends on the viewer (Edge/Chrome
handle Devanagari, some others may not). For guaranteed print fidelity, use
the flattened demo above.

## Deploy on Vercel

This app is a single FastAPI application (`main.py`) with the frontend served from
`static/`. Vercel detects FastAPI from `requirements.txt` and runs `main.py`'s
`app` as a serverless function, so **no build step or server config is needed**:

1. Push this folder to a GitHub repository.
2. Go to [vercel.com](https://vercel.com) → "Add New Project" → import the repo.
3. Vercel installs `requirements.txt`, loads `main.py` (entry point `app`), and
   routes every request to it. The `/api/*` endpoints and the static UI work as-is.
4. Open your `*.vercel.app` URL. The UI is mobile-responsive (collapsible
   single-column layout, touch-friendly inputs, safe-area support) and PDFs are
   generated server-side on download/preview.

Local development:

```powershell
pip install -r requirements.txt
python main.py
# Then open http://127.0.0.1:8000
```

`vercel.json` opts into the v2 platform; `main.py` is auto-detected as the
FastAPI entry point. The template PDF (`Perfect_Editable_Form1_fixed.pdf`) and
`schema.json` ship with the deployment and are read from disk at runtime.

## Tests

```powershell
python test_app.py
```

Checks the schema↔PDF field match, PDF filling, flattening, error handling
and the CLI.

Browser end-to-end tests (Playwright; drives a real Chromium through the
Filler → Editor round-trip, field editing/moving, undo/redo, virtualized
scrolling, print preview, and custom-template mode):

```powershell
pip install playwright
playwright install chromium   # add --with-deps on Linux/CI
python e2e_test.py
```

GitHub Actions (`.github/workflows/e2e.yml`) runs both suites on every
push and pull request.

## Files

| File | Purpose |
|---|---|
| `Perfect_Editable_Form1_fixed.pdf` | Active template (8 pages, 59 AcroForm text fields, boxes re-aligned by `fix_field_boxes.py`) — do not rename |
| `Perfect_Editable_Form1.pdf` | Original template (untouched; `.bak` is its backup) |
| `fix_field_boxes.py` | Repairs widget boxes (baselines, heights, widths, font sizes) → `_fixed.pdf` |
| `schema.json` | Field definitions the UI is built from |
| `main.py` | FastAPI server (`/api/schema`, `/api/fill`, `/api/editor/*`, static UI) |
| `pdf_fill.py` | Shared fill logic (schema loading + `pypdf` filling) |
| `pdf_editor.py` | PDF Editor backend (PyMuPDF inspect/render/search/apply/merge, in-memory only) |
| `fill_pdf.py` | CLI filler |
| `static/` | `index.html`, `styles.css`, `app.js` (Form Filler UI), `editor.html` + `editor.js` (standalone PDF Editor page) |
| `data.example.json` | Example values (fake person) in PDF format |
| `data.marathi.json` + `make_marathi_demo.py` | Marathi demo data + generator for `Demo_Marathi_Filled_Form.pdf` (flattened) and `Demo_Marathi_Editable_Fields.pdf` (`--keep-fields`) |
| `test_app.py` | Smoke tests |

> Note: dates in `data.example.json` and any JSON you load into the UI via
> **Load JSON** must be `DD/MM/YYYY` to match the PDF; the date pickers
> convert automatically when typing.
