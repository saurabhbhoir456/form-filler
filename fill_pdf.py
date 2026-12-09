"""CLI: fill the template PDF from a JSON file, without the web UI.

Usage:
    python fill_pdf.py --input data.json --output Filled_Form.pdf
    python fill_pdf.py --input data.json --output Filled_Form.pdf --flatten

data.json shape: {"p1_applicant_name": "Asha Patel", "p2_email": "asha@example.com"}
(a wrapping {"values": {...}} object is also accepted.)
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from pdf_fill import fill_pdf_file, known_field_names


def main() -> int:
    parser = argparse.ArgumentParser(description="Fill Perfect_Editable_Form1_fixed.pdf from JSON values.")
    parser.add_argument("--input", required=True, help="JSON file with field-name -> value mapping")
    parser.add_argument("--output", default="Filled_Form.pdf", help="Output PDF path (default: Filled_Form.pdf)")
    parser.add_argument("--flatten", action="store_true", help="Bake values into pages and remove form fields")
    args = parser.parse_args()

    data = json.loads(Path(args.input).read_text(encoding="utf-8"))
    values = data.get("values", data) if isinstance(data, dict) else None
    if not isinstance(values, dict):
        print("error: input JSON must be an object of field names to values", file=sys.stderr)
        return 2

    known = known_field_names()
    unknown = [k for k in values if k not in known]
    if unknown:
        print(f"warning: ignoring unknown field(s): {', '.join(sorted(unknown))}", file=sys.stderr)

    out = fill_pdf_file(values, args.output, flatten=args.flatten)
    filled = sum(1 for v in values.values() if str(v or "").strip())
    print(f"Wrote {out} ({filled} field(s) filled)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
