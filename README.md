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
- **Download filled PDF** downloads the result (named after the applicant).
  **Preview filled PDF** opens it in a new browser tab.
  Tick **Flatten PDF on download** to bake the values into the pages and
  remove the form fields (recommended if you will print/share the file);
  leave it off to keep the PDF fields editable.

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

## Files

| File | Purpose |
|---|---|
| `Perfect_Editable_Form1_fixed.pdf` | Active template (8 pages, 59 AcroForm text fields, boxes re-aligned by `fix_field_boxes.py`) — do not rename |
| `Perfect_Editable_Form1.pdf` | Original template (untouched; `.bak` is its backup) |
| `fix_field_boxes.py` | Repairs widget boxes (baselines, heights, widths, font sizes) → `_fixed.pdf` |
| `schema.json` | Field definitions the UI is built from |
| `main.py` | FastAPI server (`/api/schema`, `/api/fill`, static UI) |
| `pdf_fill.py` | Shared fill logic (schema loading + `pypdf` filling) |
| `fill_pdf.py` | CLI filler |
| `static/` | `index.html`, `styles.css`, `app.js` (the UI) |
| `data.example.json` | Example values (fake person) in PDF format |
| `data.marathi.json` + `make_marathi_demo.py` | Marathi demo data + generator for `Demo_Marathi_Filled_Form.pdf` (flattened) and `Demo_Marathi_Editable_Fields.pdf` (`--keep-fields`) |
| `test_app.py` | Smoke tests |

> Note: dates in `data.example.json` and any JSON you load into the UI via
> **Load JSON** must be `DD/MM/YYYY` to match the PDF; the date pickers
> convert automatically when typing.
