"""Generate a demo filled PDF with Marathi (Devanagari) data.

Why the extra machinery? The template's form fields use Helvetica, which has
no Devanagari glyphs, and most PDF text APIs do not shape complex scripts
(conjuncts like द्य in विद्यार्थिनी, or matras like ि in महिने, break).

So this script:
  1. Stores the Marathi values in the AcroForm fields (data stays extractable
     via the field names, exactly like the normal filler).
  2. Stamps properly shaped Marathi text images (Pillow + raqm shaping with
     the Nirmala font) precisely over each field box, at a uniform font size
     (--font-size, default 11pt); long text wraps in tall boxes and only
     shrinks when a short single-line box cannot fit it any other way.
     Each stamp knocks out the printed dotted leader behind its glyphs
     (feathered patch in the local paper colour). The template's widget
     boxes are already aligned to the printed baselines by
     fix_field_boxes.py, so stamps are placed exactly over each box.
  3. Either removes the widget annotations entirely (default — safest for
     printing; merely hiding them with NoView is NOT enough, because some
     viewers regenerate the field appearance at print time and overlay
     garbled Helvetica text), or, with --keep-fields, keeps the editable
     widgets: each field's appearance is the shaped stamp, the Nirmala font
     is embedded in the AcroForm (/DR + /DA), and NeedAppearances is off so
     viewers display/print the appearances as-is.

Usage:
    python make_marathi_demo.py [--input data.marathi.json] [--output Demo_Marathi_Filled_Form.pdf]
    python make_marathi_demo.py --keep-fields   # -> Demo_Marathi_Editable_Fields.pdf

Requires: pip install pymupdf pillow  (plus the app's normal requirements)
Font:     bundled Noto Sans Devanagari (fonts/NotoSansDevanagari-Regular.ttf,
          OFL) by default -- ships with the deployment so it also works on
          Linux/serverless runtimes with no system Devanagari font;
          system Nirmala/Mangal are fallbacks. Override with --font <path>.
"""
from __future__ import annotations

import argparse
import ctypes
import io
import json
import logging
import re
import statistics
import sys
import warnings
from functools import lru_cache
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def _preload_bundled_fribidi() -> None:
    """Make Pillow's RAQM shaping work on Linux/serverless hosts.

    Pillow's wheels vendor libraqm but load ``libfribidi.so.0`` dynamically
    at runtime. On hosts without a system FriBiDi (e.g. Vercel),
    ``features.check("raqm")`` is False and Pillow silently falls back to
    BASIC layout, which breaks Devanagari conjuncts/matras (verified: the
    deployed stamps were pixel-identical to BASIC renders). Preloading the
    bundled copy (Debian libfribidi0 1.0.8, SONAME libfribidi.so.0, depends
    only on libc) with RTLD_GLOBAL makes Pillow's dlopen find it.

    IMPORTANT: this must run BEFORE Pillow is imported. Pillow's C module
    tries to load FriBiDi when it is first initialised and caches the
    failure permanently for the process -- preloading afterwards (verified
    with a diagnostic endpoint on the deployed host) has no effect.
    """
    if not sys.platform.startswith("linux"):
        return
    for cand in (BASE_DIR / "native" / "libfribidi.so.0",
                 BASE_DIR / "fonts" / "libfribidi.so.0"):
        if cand.exists():
            try:
                ctypes.CDLL(str(cand), mode=ctypes.RTLD_GLOBAL)
            except OSError:
                pass
            break


_preload_bundled_fribidi()

import pymupdf
from PIL import Image, ImageDraw, ImageFilter, ImageFont, features
from pypdf import PdfReader, PdfWriter
from pypdf.generic import BooleanObject, NameObject

from pdf_fill import PDF_PATH, fill_pdf_bytes

SCALE = 4  # render stamps at ~288 dpi equivalent (72pt * 4) for crisp printing

FONT_CANDIDATES = [
    # Bundled font first: ships with the repo/deployment (incl. Vercel's
    # Linux runtime, which has no system Devanagari font) so local and
    # deployed output are identical. Noto Sans Devanagari is OFL-licensed
    # and covers Devanagari + Latin + digits.
    BASE_DIR / "fonts" / "NotoSansDevanagari-Regular.ttf",
    BASE_DIR / "fonts" / "Mangal.ttf",
    Path(r"C:\Windows\Fonts\Nirmala.ttc"),
    Path(r"C:\Windows\Fonts\NirmalaUI.ttf"),
    Path(r"C:\Windows\Fonts\mangal.ttf"),
    Path("/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf"),
    Path("/usr/share/fonts/truetype/lohits/Lohit-Devanagari.ttf"),
]


def find_font(explicit: str | None) -> Path:
    if explicit:
        p = Path(explicit)
        if p.exists():
            return p
        raise FileNotFoundError(f"Font not found: {p}")
    for p in FONT_CANDIDATES:
        if p.exists():
            return p
    raise FileNotFoundError(
        "No Devanagari font found. Install Noto Sans Devanagari, place a "
        "font in fonts/, or pass --font <path-to-ttf>."
    )


DEFAULT_FONT_SIZE_PT = 11.0


@lru_cache(maxsize=128)
def _font_at(font_path: Path, px: int):
    # RAQM (HarfBuzz shaping) is needed for correct conjuncts/matras. Some
    # deployment wheels lack it -- fall back to BASIC instead of crashing,
    # so the PDF still generates (shaping is less accurate, but readable).
    if features.check("raqm"):
        try:
            return ImageFont.truetype(str(font_path), px, layout_engine=ImageFont.Layout.RAQM)
        except Exception:
            pass
    return ImageFont.truetype(str(font_path), px)


def _wrap(text: str, font, max_w: float) -> list[str]:
    """Greedy word-wrap. An over-wide single word stays whole (size must shrink)."""
    words = text.split()
    if not words:
        return [text]
    lines, cur = [], ""
    for word in words:
        trial = word if not cur else f"{cur} {word}"
        if cur and font.getlength(trial) > max_w:
            lines.append(cur)
            cur = word
        else:
            cur = trial
    if cur:
        lines.append(cur)
    return lines


# Vertical padding added above/below the box when stamping onto the page
# (flattened output only). Even after fix_field_boxes.py normalises box
# heights (>=17pt), a little headroom keeps tall glyphs (matras above the
# headline) from clipping at the canvas edge. Editable appearances must
# stay exactly box-sized, so they get no padding (vpad=0).
STAMP_VPAD_PT = 1.5


_BBOX_CACHE: dict = {}


def _text_bbox(draw, font, s: str):
    """draw.textbbox((0,0), s, font) memoized by (font px size, text).

    RAQM shaping makes each measurement cost several ms; identical
    (size, text) pairs recur across size trials and fields.
    """
    key = (getattr(font, "size", None), s)
    hit = _BBOX_CACHE.get(key)
    if hit is None:
        hit = draw.textbbox((0, 0), s, font=font)
        if len(_BBOX_CACHE) > 4096:
            _BBOX_CACHE.clear()
        _BBOX_CACHE[key] = hit
    return hit


def stamp_png(text: str, width_pt: float, height_pt: float, align: int,
              font_path: Path, target_pt: float = DEFAULT_FONT_SIZE_PT,
              vpad_pt: float = STAMP_VPAD_PT,
              knockout_rgb: tuple = (255, 255, 255)) -> bytes:
    """Render one field's text as a PNG sized to its box (pt), plus ``vpad_pt``
    of transparent padding above/below so glyphs never clip at the box edge.

    Font size is uniform (``target_pt``) for every field — it only shrinks
    when the text cannot fit the box at that size. Tall boxes may wrap the
    text onto a second line instead of shrinking. A paper-coloured patch is
    painted behind each line's glyphs first, knocking out the printed
    dotted leaders that would otherwise show through between letters.
    The text block is centred in its box; boxes are aligned to the printed
    baselines by fix_field_boxes.py, so no per-field offsets are needed.
    """
    w = max(8, int(round(width_pt * SCALE)))
    box_h = max(8, int(round(height_pt * SCALE)))
    vpad = int(round(vpad_pt * SCALE))
    h = box_h + 2 * vpad
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    pad = 3
    max_w = w - 2 * pad

    def visual_h(font, s: str) -> int:
        _l, t, _r, b = _text_bbox(draw, font, s)
        return b - t

    target_px = max(8, int(round(target_pt * SCALE)))
    min_px = max(8, int(round(5.5 * SCALE)))
    chosen = None  # (font, lines, pitch_px)
    for size in range(target_px, min_px - 1, -2):
        font = _font_at(font_path, size)
        lines = _wrap(text, font, max_w)
        if any(font.getlength(line) > max_w for line in lines):
            continue
        pitch = int(size * 1.35)
        block_h = pitch * (len(lines) - 1) + max(visual_h(font, line) for line in lines)
        # A wrapped (multi-line) block must fit inside the box itself --
        # never spill onto the printed line below. A single line may use
        # the padded canvas height, so its size is governed by width fit.
        limit_h = (box_h - 2) if len(lines) > 1 else (h - 2)
        if block_h <= limit_h:
            chosen = (font, lines, pitch)
            break

    if chosen is None:
        # Fallback for long text in a short single-line box: shrink one line
        # to fit the width (below target if necessary).
        size = min_px
        while size > int(round(4 * SCALE)):
            font = _font_at(font_path, size)
            if font.getlength(text) <= max_w:
                break
            size -= 1
        chosen = (_font_at(font_path, size), [text], int(size * 1.35))

    font, lines, pitch = chosen
    if align == 1:  # center
        x, anchor_h = w / 2, "m"
    elif align == 2:  # right
        x, anchor_h = w - pad, "r"
    else:  # left (default)
        x, anchor_h = pad, "l"

    # Block is centred in the *box* area (inside the padding).
    centre_y = vpad + box_h / 2
    positions = []
    for i, line in enumerate(lines):
        y = centre_y + (i - (len(lines) - 1) / 2) * pitch
        positions.append((x, y, line))

    # Knock out whatever is printed under the glyphs (dotted leaders) so the
    # dots do not show through between letters. The patch hugs each line's
    # actual glyph bbox, so printed labels/dots outside the text survive.
    # Edges are feathered (blurred mask) and filled with the local paper
    # colour, so the patch blends into the scanned page instead of showing
    # as a hard-edged rectangle.
    kx = max(2, int(round(0.5 * SCALE)))
    ky = max(1, int(round(0.3 * SCALE)))
    mask = Image.new("L", (w, h), 0)
    mdraw = ImageDraw.Draw(mask)
    for px, py, line in positions:
        gx0, gy0, gx1, gy1 = draw.textbbox((px, py), line, font=font, anchor=f"{anchor_h}m")
        mdraw.rectangle([gx0 - kx, gy0 - ky, gx1 + kx, gy1 + ky], fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(radius=max(1.0, 0.5 * SCALE)))
    # Composite as a paper-coloured layer carrying the mask as its alpha
    # (paste() would blend against transparent black and grey the edges).
    layer = Image.new("RGBA", (w, h), knockout_rgb + (0,))
    layer.putalpha(mask)
    img = Image.alpha_composite(img, layer)
    draw = ImageDraw.Draw(img)

    for px, py, line in positions:
        draw.text((px, py), line, font=font, fill=(0, 0, 0, 255),
                  anchor=f"{anchor_h}m")

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def field_parent_xref(doc, widget) -> int | None:
    """Xref of the field dict (/Parent of the widget), or None."""
    try:
        m = re.search(r"/Parent\s+(\d+)\s+\d+\s+R", doc.xref_object(widget.xref))
        return int(m.group(1)) if m else None
    except Exception:
        return None


def widget_align(doc, widget) -> int:
    """Text alignment from the field's /Q entry (0=left, 1=center, 2=right)."""
    try:
        obj = doc.xref_object(field_parent_xref(doc, widget) or widget.xref)
        m = re.search(r"/Q\s+(\d+)", obj)
        return int(m.group(1)) if m else 0
    except Exception:
        return 0


def _paper_color(template_page, rect, cache: dict | None = None) -> tuple:
    """Median background colour just outside a field rect in the template.

    The form pages are scans, so their "white" is slightly off-white and
    varies by page/region. Painting the knockout patches (dotted-leader
    removal in stamp_png) with the sampled local paper colour makes the
    patches blend into the scan instead of showing as white rectangles.

    With ``cache`` (page_no -> (w, h, n, samples)), each template page is
    rendered once at 72 dpi instead of once per field (a clipped render
    still builds the full page display list internally each time).
    """
    clip = pymupdf.Rect(max(0.0, rect.x0 - 7), max(0.0, rect.y0 - 7),
                        min(template_page.rect.width, rect.x1 + 7),
                        min(template_page.rect.height, rect.y1 + 7))
    if clip.width < 4 or clip.height < 4:
        return (255, 255, 255)
    if cache is not None and template_page.number in cache:
        w, h, n, samples = cache[template_page.number]
        x0 = max(0, int(round(clip.x0)))
        x1 = min(w, int(round(clip.x1)))
        y0 = max(0, int(round(clip.y0)))
        y1 = min(h, int(round(clip.y1)))
    else:
        pix = template_page.get_pixmap(dpi=72)  # 72 dpi == 1 px per pt, full page
        w, h, n, samples = pix.width, pix.height, pix.n, pix.samples
        if cache is not None:
            cache[template_page.number] = (w, h, n, samples)
        x0 = max(0, int(round(clip.x0)))
        x1 = min(w, int(round(clip.x1)))
        y0 = max(0, int(round(clip.y0)))
        y1 = min(h, int(round(clip.y1)))
    border = []

    def px(x, y):
        i = (y * w + x) * n
        return samples[i:i + 3]

    for x in range(x0, x1):
        for y in (y0, y0 + 1, y1 - 2, y1 - 1):
            border.append(px(x, y))
    for y in range(y0, y1):
        for x in (x0, x0 + 1, x1 - 2, x1 - 1):
            border.append(px(x, y))
    # The ring often runs along dotted leaders / printed lines, so most of
    # its pixels are ink or ink haloes. Paper is the bright minority/majority
    # -- keep only bright pixels and take their median.
    bright = [p for p in border if min(p) > 200]
    if not bright:
        return (255, 255, 255)
    return tuple(int(statistics.median([p[c] for p in bright])) for c in range(3))


def _add_image_xobject(doc, png_bytes: bytes) -> int:
    """Create an RGB image XObject (+ grayscale SMask) from a stamp PNG.

    update_stream() compresses the raw bytes itself, so pass them raw.
    """
    im = Image.open(io.BytesIO(png_bytes)).convert("RGBA")
    w, h = im.size
    smask = doc.get_new_xref()
    doc.update_object(
        smask,
        f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} "
        f"/ColorSpace /DeviceGray /BitsPerComponent 8 >>",
    )
    doc.update_stream(smask, im.getchannel("A").tobytes())
    imgx = doc.get_new_xref()
    doc.update_object(
        imgx,
        f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} "
        f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask {smask} 0 R >>",
    )
    doc.update_stream(imgx, im.convert("RGB").tobytes())
    return imgx


def remove_widgets(pdf_bytes: bytes) -> bytes:
    """Remove every widget annotation (and each field's /Kids), keeping the
    AcroForm field values. With no widgets left, no viewer can regenerate a
    Helvetica appearance at print time and overlay it on the Marathi stamps.
    """
    reader = PdfReader(io.BytesIO(pdf_bytes))
    writer = PdfWriter()
    writer.append(reader)

    for page in writer.pages:
        if "/Annots" in page:
            del page[NameObject("/Annots")]

    root = writer._root_object
    if root is not None and "/AcroForm" in root:
        acro = root["/AcroForm"].get_object()
        field_objs = []

        def walk(obj):
            obj = obj.get_object()
            field_objs.append(obj)
            for kid in list(obj.get("/Kids", []) or []):
                walk(kid)

        for ref in list(acro.get("/Fields", []) or []):
            walk(ref)
        for obj in field_objs:
            if "/Kids" in obj:
                del obj[NameObject("/Kids")]
        acro[NameObject("/NeedAppearances")] = BooleanObject(False)

    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def build(values: dict, font_path: Path, target_pt: float = DEFAULT_FONT_SIZE_PT,
          keep_fields: bool = False) -> bytes:
    # pypdf warns that Helvetica can't encode Devanagari appearances — expected:
    # the /V values are stored correctly and we stamp shaped text over the boxes.
    for _name in ("pypdf", "pypdf._writer", "pypdf.generic._appearance_stream"):
        logging.getLogger(_name).addFilter(
            lambda r: "characters not supported by font encoding" not in r.getMessage()
        )
    warnings.filterwarnings(
        "ignore", message=".*characters not supported by font encoding.*"
    )
    # 1) Field values stored correctly (UTF-16 /V) by the normal filler.
    base = fill_pdf_bytes(values, flatten=False)
    doc = pymupdf.open(stream=base, filetype="pdf")
    da_str = f"(/Nirmala {target_pt:g} Tf 0 0 0 rg)"

    # For editable output, embed the Devanagari font so the AcroForm can
    # reference it (/DR) and fields can default to it (/DA).
    font_xref = None
    if keep_fields:
        doc[0].insert_font(fontname="Nirmala", fontfile=str(font_path))
        font_xref = next(
            (f[0] for f in doc[0].get_fonts(full=True) if f[4] == "Nirmala"), None
        )

    # Pristine template, used only to sample each field's local paper
    # colour for the knockout patches (see _paper_color).
    paper_doc = pymupdf.open(str(PDF_PATH))

    stamped, skipped = 0, []
    paper_cache: dict = {}
    for page_no, page in enumerate(doc):
        for widget in page.widgets():
            name = widget.field_name
            if name not in values:
                continue
            rect = widget.rect
            if rect.width < 2 or rect.height < 2:
                skipped.append(name)
                continue

            # 2) Stamp shaped Marathi text exactly over the field box.
            #    Flattened output gets a padded canvas (expanded placement
            #    rect below) so glyphs never clip at the box edge; editable
            #    appearances must fit the box, so they get no padding.
            vpad = 0.0 if keep_fields else STAMP_VPAD_PT
            png = stamp_png(str(values[name]), rect.width, rect.height,
                            widget_align(doc, widget), font_path, target_pt,
                            vpad_pt=vpad,
                            knockout_rgb=_paper_color(paper_doc[page_no], rect, paper_cache))
            if keep_fields:
                # Put the stamp in the widget's appearance stream instead of
                # the page content: the field stays editable, and viewers
                # display/print this appearance (NeedAppearances is off).
                imgx = _add_image_xobject(doc, png)
                ap = doc.get_new_xref()
                stream = f"q {rect.width:.2f} 0 0 {rect.height:.2f} 0 0 cm /StampIm Do Q".encode()
                doc.update_object(
                    ap,
                    f"<< /Type /XObject /Subtype /Form "
                    f"/BBox [0 0 {rect.width:.2f} {rect.height:.2f}] "
                    f"/Resources << /XObject << /StampIm {imgx} 0 R >> >> >>",
                )
                doc.update_stream(ap, stream)
                doc.xref_set_key(widget.xref, "AP", f"<< /N {ap} 0 R >>")
                doc.xref_set_key(widget.xref, "F", "4")  # visible + printable
                parent_xref = field_parent_xref(doc, widget)
                if parent_xref:
                    doc.xref_set_key(parent_xref, "DA", da_str)
            else:
                # Placement rect grows by the stamp's vertical padding so
                # the (taller) PNG is not squished into the box height.
                place_rect = pymupdf.Rect(rect.x0, rect.y0 - vpad,
                                          rect.x1, rect.y1 + vpad)
                page.insert_image(place_rect, stream=png, keep_proportion=False)
            stamped += 1

    if keep_fields:
        kind, val = doc.xref_get_key(doc.pdf_catalog(), "AcroForm")
        acro_xref = int(val.split()[0]) if kind == "xref" else None
        if acro_xref:
            if font_xref:
                doc.xref_set_key(acro_xref, "DR/Font/Nirmala", f"{font_xref} 0 R")
            doc.xref_set_key(acro_xref, "NeedAppearances", "false")
            doc.xref_set_key(acro_xref, "DA", da_str)
        try:
            doc.subset_fonts()
        except Exception:
            pass
        out = io.BytesIO()
        doc.save(out, garbage=3, deflate=True)
        print(f"Stamped {stamped} field appearance(s)" + (f"; skipped (bad rect): {', '.join(skipped)}" if skipped else ""))
        return out.getvalue()

    out = io.BytesIO()
    doc.save(out, garbage=3, deflate=True)

    # 3) Remove the widgets so no viewer can regenerate (and print) a
    #    Helvetica appearance over the stamps. Field values are kept.
    result = remove_widgets(out.getvalue())
    print(f"Stamped {stamped} field(s)" + (f"; skipped (bad rect): {', '.join(skipped)}" if skipped else ""))
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description="Make a Marathi demo filled PDF.")
    ap.add_argument("--input", default=str(BASE_DIR / "data.marathi.json"))
    ap.add_argument("--output", default=None,
                    help="Output PDF (default: Demo_Marathi_Filled_Form.pdf, or "
                         "Demo_Marathi_Editable_Fields.pdf with --keep-fields)")
    ap.add_argument("--keep-fields", action="store_true",
                    help="Keep editable form fields (stamp appearances + embedded "
                         "Nirmala font) instead of the flattened print copy")
    ap.add_argument("--font", default=None, help="Path to a Devanagari TTF/TTC (default: auto-detect Nirmala)")
    ap.add_argument("--font-size", type=float, default=DEFAULT_FONT_SIZE_PT,
                    help=f"Uniform filled-text size in points (default: {DEFAULT_FONT_SIZE_PT:g}); "
                         "text shrinks only when it cannot fit its box")
    args = ap.parse_args()

    data = json.loads(Path(args.input).read_text(encoding="utf-8"))
    values = data.get("values", data)
    if not isinstance(values, dict) or not values:
        print("error: input JSON must be an object of field names to values", file=sys.stderr)
        return 2

    try:
        font_path = find_font(args.font)
    except FileNotFoundError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(f"Using font: {font_path}")
    pdf = build(values, font_path, args.font_size, keep_fields=args.keep_fields)
    output = args.output or str(BASE_DIR / (
        "Demo_Marathi_Editable_Fields.pdf" if args.keep_fields else "Demo_Marathi_Filled_Form.pdf"
    ))
    Path(output).write_bytes(pdf)
    print(f"Wrote {output} ({len(pdf):,} bytes, {len(values)} field(s))")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
