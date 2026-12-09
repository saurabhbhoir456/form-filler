"""Fix the AcroForm widget boxes in the form template PDF.

The template was apparently built by hand: most widget rects sit a few
points *above* their printed baselines (the dotted leaders / neighbouring
printed text), several boxes are barely taller than one text line so
glyphs clip, a few are needlessly narrow, and 20 fields have font size 0
("auto") while the rest use Helvetica 10 -- so different viewers render
the same value at different sizes/positions.

This script repairs the template and writes Perfect_Editable_Form1_fixed.pdf
(the original Perfect_Editable_Form1.pdf is left untouched, so it also works
while the original is open in a viewer):
  * DY: vertical shift per field (points, +down) onto the printed
    baseline. Values came from measuring the printed text/dots in the
    page artwork (pymupdf get_drawings) cross-checked against the
    visually-calibrated dy values in make_marathi_demo.FIELD_TWEAKS.
  * MIN_H: every single-line box is grown to at least this height,
    centred on its (shifted) centre, so an 11pt line fits without
    clipping. Multi-line-tall boxes (p3_address, p4_qual) keep height.
  * Widen: a few boxes whose neighbours leave free space are extended
    right (noted per field). Boxes whose printed blank truly ends
    (p6_address, p7_address inline blanks) are NOT widened.
  * DA: every field gets an explicit default-appearance string
    "/Helv 10 Tf 0 0 0 rg" and font size 10, replacing the size-0
    ("auto") fields, so all viewers draw filled values identically.

Usage:
    python fix_field_boxes.py            # write Perfect_Editable_Form1_fixed.pdf
    python fix_field_boxes.py --check    # print planned rects, change nothing

MacOS/Linux note: none -- pure pymupdf, paths are relative to this file.
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from pathlib import Path

import pymupdf

BASE_DIR = Path(__file__).resolve().parent
SRC_PDF = BASE_DIR / "Perfect_Editable_Form1.pdf"
OUT_PDF = BASE_DIR / "Perfect_Editable_Form1_fixed.pdf"
BACKUP = BASE_DIR / "Perfect_Editable_Form1.pdf.bak"

PAGE_W, PAGE_H = 612.0, 792.0
MIN_SINGLE_H = 17.0          # minimum height for single-line boxes
DA_STR = "/Helv 10 Tf 0 0 0 rg"

# Vertical shift (points, +down) onto the printed baseline, per field.
# Derived from the page artwork; fields not listed are already aligned.
DY = {
    "p1_applicant_name": 2.0,
    "p2_address": 1.4,
    "p2_date": -1.0,
    "p2_exam_month": 3.0,
    "p2_bottom_name": -0.7,
    "p3_name": -1.9,
    "p3_name_english": 1.5,
    "p3_father": -4.1,
    "p3_exam_passed": 2.5,
    "p3_dob": -3.2,
    "p3_height": -3.2,
    "p3_blood": -2.7,
    "p3_place_of_birth": -2.7,
    "p3_practical_work_experience": 2.5,
    "p4_name": -0.9,
    "p4_dob": -3.3,
    "p4_train_dur": -2.0,
    "p4_train_place": -2.0,
    "p4_challan_no": 1.4,
    "p4_challan_date": -2.8,
    "p4_state": -3.1,
    "p4_aadhar": 2.0,
    "p4_date": -3.9,
    "p4_age": -2.8,
    "p4_applicant_name": 3.0,
    "p4_father_name": 3.0,
    "p4_applicant_age": 3.0,
    "p4_business_job": 3.0,
    "p4_email": -3.8,
    "p4_blood_group": -2.0,
    "p6_decl_name": 3.0,
    "p6_decl_father_name": 3.0,
    "p6_age": 3.0,
    "p6_aadhar": 1.0,
    "p6_address": 2.0,
    "p6_date": -1.2,
    "p7_decl_name": 2.5,
    "p7_father_name": 2.5,
    "p7_age": 3.0,
    "p7_number": 1.0,
    "p7_address": 2.0,
    "p7_name": 2.7,
    "p7_date": 1.3,
    "p8_address": -2.0,
    "p8_mobile": -4.2,
    "p8_email": -2.2,
}

# Fields allowed to keep growing taller (already tall/multi-line boxes).
KEEP_TALL = {"p3_address", "p4_qual"}

# Right-edge extension (points) where the neighbouring printed label
# leaves free space. p4_age: printed "वय:-" label ends ~x460, box was
# 63 wide; extend to x=572. p4_dob: extend to x=445 (age label starts
# ~x460). p4_applicant_age: extend into the gap before "वर्ष" (x~570).
WIDEN_RIGHT = {
    "p4_age": 572.0,
    "p4_dob": 445.0,
    "p4_applicant_age": 568.0,
}


def planned_rect(name: str, r) -> pymupdf.Rect:
    """New widget rect for a field: shift, height normalisation, widening."""
    dy = DY.get(name, 0.0)
    cy = (r.y0 + r.y1) / 2 + dy
    h = r.height
    if name not in KEEP_TALL:
        h = max(h, MIN_SINGLE_H)
    x1 = WIDEN_RIGHT.get(name, r.x1)
    y0, y1 = cy - h / 2, cy + h / 2
    # Clamp inside the page.
    if y0 < 0:
        y1 -= y0
        y0 = 0.0
    if y1 > PAGE_H:
        y0 -= (y1 - PAGE_H)
        y1 = PAGE_H
    return pymupdf.Rect(r.x0, y0, x1, y1)


def main() -> int:
    ap = argparse.ArgumentParser(description="Repair widget boxes -> Perfect_Editable_Form1_fixed.pdf")
    ap.add_argument("--check", action="store_true", help="print planned rects only, change nothing")
    args = ap.parse_args()

    doc = pymupdf.open(str(SRC_PDF))
    changed = 0
    nosize = 0
    for pno, page in enumerate(doc, 1):
        for w in page.widgets():
            name = w.field_name
            new = planned_rect(name, w.rect)
            moved = (abs(new.x0 - w.rect.x0) > 0.01 or abs(new.y0 - w.rect.y0) > 0.01
                     or abs(new.x1 - w.rect.x1) > 0.01 or abs(new.y1 - w.rect.y1) > 0.01)
            if w.text_fontsize == 0:
                nosize += 1
            if args.check:
                note = []
                if "dy" in DY or name in DY:
                    note.append(f"dy={DY.get(name, 0):+.1f}")
                if new.height != w.rect.height:
                    note.append(f"H {w.rect.height:.1f}->{new.height:.1f}")
                if new.x1 != w.rect.x1:
                    note.append(f"W {w.rect.width:.0f}->{new.width:.0f}")
                if moved:
                    print(f"p{pno} {name:34s} ({w.rect.x0:.0f},{w.rect.y0:.0f})-({w.rect.x1:.0f},{w.rect.y1:.0f})"
                          f" -> ({new.x0:.0f},{new.y0:.0f})-({new.x1:.0f},{new.y1:.0f})  {' '.join(note)}")
                continue
            if moved:
                w.rect = new
                w.update()
                changed += 1
            # Normalise font size / default appearance on the field dict.
            if w.text_fontsize == 0:
                w.text_fontsize = 10
                w.update()
            parent_xref = w.parent.xref if w.parent else w.xref
            obj = doc.xref_object(parent_xref)
            if "/DA" not in obj:
                doc.xref_set_key(parent_xref, "DA", f"({DA_STR})")

    if args.check:
        print(f"\n{len(DY)} fields have dy entries; heights normalised to >={MIN_SINGLE_H}pt "
              f"(except {sorted(KEEP_TALL)}); {len(WIDEN_RIGHT)} widened right.")
        shim = "p4_train_dur/p4_train_place use a clamped -2.0 (raw artwork measure hits labels on other rows)"
        print(shim)
        return 0

    if changed == 0 and nosize == 0:
        print("Nothing to fix -- boxes already aligned.")
        return 0
    if not BACKUP.exists():
        shutil.copy2(SRC_PDF, BACKUP)
        print(f"Backed up original -> {BACKUP.name}")
    # Write via a temp file so the result is never half-written, then
    # atomically move it into place (the source stays untouched).
    tmp = OUT_PDF.with_suffix(".pdf.tmp")
    doc.save(str(tmp), garbage=3, deflate=True)
    doc.close()
    tmp.replace(OUT_PDF)
    print(f"Fixed {changed} box(es); normalised {nosize} size-0 field(s) to Helv 10.")
    print(f"Wrote {OUT_PDF.name} ({OUT_PDF.stat().st_size:,} bytes); {SRC_PDF.name} untouched")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
