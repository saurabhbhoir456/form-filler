"""Smoke tests for the form-filler app (no pytest needed).

Run:  python test_app.py
Checks: schema endpoint fields match the PDF, filling sets values,
unknown field names are rejected, flattening works, CLI fills a file.
"""
from __future__ import annotations

import io
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient
from pypdf import PdfReader

from main import app
from pdf_fill import fill_pdf_bytes, known_field_names, load_schema

SAMPLE = {
    "p1_applicant_name": "Asha Ramesh Patel",
    "p2_email": "asha.patel@example.com",
    "p3_name_english": "Asha Ramesh Patel",
    "p3_dob": "17/05/2000",
    "p4_aadhar": "1234 5678 9012",
}


def assert_eq(a, b, msg):
    if a != b:
        raise AssertionError(f"{msg}: {a!r} != {b!r}")


def field_values(pdf_bytes):
    fields = PdfReader(io.BytesIO(pdf_bytes)).get_fields() or {}
    return {k: v.get("/V") for k, v in fields.items()}


def main() -> int:
    client = TestClient(app)
    failures = 0

    def check(name, fn):
        nonlocal failures
        try:
            fn()
            print(f"PASS  {name}")
        except Exception as exc:
            failures += 1
            print(f"FAIL  {name}: {exc}")

    def schema_ok():
        r = client.get("/api/schema")
        assert_eq(r.status_code, 200, "schema status")
        body = r.json()
        assert_eq(body["field_count"], 59, "field_count")
        assert_eq({f["name"] for f in body["fields"]}, known_field_names(), "schema fields")
        # Schema must cover every AcroForm field actually in the template PDF.
        from pdf_fill import PDF_PATH
        pdf_fields = set(PdfReader(str(PDF_PATH)).get_fields() or {})
        assert_eq({f["name"] for f in body["fields"]}, pdf_fields, "schema vs PDF fields")
        english = next(f for f in body["fields"] if f["name"] == "p3_name_english")
        assert_eq(english["page"], 3, "p3_name_english page")
        # Page numbers corrected from the PDF (schema.json has nulls for some).
        assert all(f["page"] for f in body["fields"]), "every field should have a page"

    def ui_served():
        r = client.get("/")
        assert_eq(r.status_code, 200, "index status")
        assert "Form Filler" in r.text, "index should contain the app title"

    def fill_ok():
        r = client.post("/api/fill", json={"values": SAMPLE})
        assert_eq(r.status_code, 200, "fill status")
        assert r.headers["content-type"].startswith("application/pdf"), "should return PDF"
        got = field_values(r.content)
        for k, v in SAMPLE.items():
            assert_eq(got.get(k), v, f"filled value for {k}")

    def flat_dict_ok():
        r = client.post("/api/fill", json=SAMPLE)
        assert_eq(r.status_code, 200, "flat fill status")

    def unknown_rejected():
        r = client.post("/api/fill", json={"values": {"not_a_field": "x"}})
        assert_eq(r.status_code, 400, "unknown field status")

    def flatten_ok():
        # Flattened PDF: widgets are removed and values become page content,
        # so check the extracted text instead of get_fields().
        pdf = fill_pdf_bytes(SAMPLE, flatten=True)
        text = "".join((p.extract_text() or "") for p in PdfReader(io.BytesIO(pdf)).pages)
        assert "Asha Ramesh Patel" in text, "flattened value should appear in page text"
        assert not field_values(pdf), "flattened PDF should have no form fields left"

    def cli_ok():
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "in.json"
            out = Path(tmp) / "out.pdf"
            src.write_text(json.dumps({"values": SAMPLE}), encoding="utf-8")
            r = subprocess.run(
                [sys.executable, "fill_pdf.py", "--input", str(src), "--output", str(out)],
                capture_output=True, text=True, cwd=Path(__file__).resolve().parent,
            )
            assert_eq(r.returncode, 0, f"CLI exit code ({r.stderr})")
            assert_eq(field_values(out.read_bytes()).get("p2_email"), SAMPLE["p2_email"], "CLI filled email")

    def health_ok():
        r = client.get("/api/health")
        assert_eq(r.status_code, 200, "health status")
        assert_eq(r.json()["status"], "ok", "health body")

    for name, fn in [
        ("health", health_ok),
        ("schema matches PDF fields (59, pages resolved)", schema_ok),
        ("UI served at /", ui_served),
        ("POST /api/fill sets PDF field values", fill_ok),
        ("POST /api/fill accepts flat dict too", flat_dict_ok),
        ("unknown field names rejected (400)", unknown_rejected),
        ("flatten=True keeps values", flatten_ok),
        ("CLI fill_pdf.py produces filled PDF", cli_ok),
    ]:
        check(name, fn)

    print("\nAll tests passed." if failures == 0 else f"\n{failures} test(s) FAILED.")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
