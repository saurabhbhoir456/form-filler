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


def synth_pdf_bytes():
    """Small 2-page PDF with searchable text, a text field and a checkbox."""
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_text((72, 100), "Hello confidential world", fontsize=14)
    tw = pymupdf.Widget()
    tw.field_name = "mytext"
    tw.rect = pymupdf.Rect(100, 150, 320, 172)
    tw.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
    page.add_widget(tw)
    cw = pymupdf.Widget()
    cw.field_name = "mycheck"
    cw.rect = pymupdf.Rect(100, 200, 122, 222)
    cw.field_type = pymupdf.PDF_WIDGET_TYPE_CHECKBOX
    page.add_widget(cw)
    page2 = doc.new_page(width=612, height=792)
    page2.insert_text((72, 100), "Second page here", fontsize=14)
    return doc.tobytes()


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
        assert_eq(r.json()["pdf_editor"], True, "health advertises pdf_editor")

    def editor_inspect_template():
        from pdf_fill import PDF_PATH

        r = client.post(
            "/api/editor/inspect",
            files={"file": ("t.pdf", PDF_PATH.read_bytes(), "application/pdf")},
        )
        assert_eq(r.status_code, 200, "editor inspect status")
        body = r.json()
        assert_eq(body["page_count"], 8, "template page count")
        fields = {f["name"]: f for f in body["fields"]}
        assert_eq(len(fields), 59, "template fields detected")
        assert_eq(fields["p1_applicant_name"]["page"], 0, "p1 field on page 1")
        x0, y0, x1, y1 = fields["p1_applicant_name"]["rect"]
        assert 0 <= x0 < x1 <= 612 and 0 <= y0 < y1 <= 792, "field rect inside page"
        assert_eq(body["pages"][0]["width"], 612, "page width in points")

    def editor_render_and_search():
        data = synth_pdf_bytes()
        r = client.post(
            "/api/editor/render",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"page": 0, "zoom": 1.0},
        )
        assert_eq(r.status_code, 200, "render status")
        assert r.headers["content-type"].startswith("image/png"), "render returns PNG"
        assert_eq(r.content[:4], b"\x89PNG", "PNG signature")
        r = client.post(
            "/api/editor/search",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"query": "confidential"},
        )
        assert_eq(r.status_code, 200, "search status")
        assert_eq(r.json()["count"], 1, "one confidential match")
        assert_eq(r.json()["matches"][0]["page"], 0, "match on page 1")

    def editor_render_hides_widget_appearances():
        # Regression: the editor draws HTML overlays for fields on top of the
        # rendered page, so a filled PDF's printed field appearances must be
        # excludable from the render — otherwise every value shows twice
        # (and moved fields ghost at their original position).
        from PIL import Image

        filled = fill_pdf_bytes({"p2_name": "Asha Patel"}, flatten=False)
        info = client.post(
            "/api/editor/inspect",
            files={"file": ("f.pdf", filled, "application/pdf")},
        ).json()
        fld = next(f for f in info["fields"] if f["name"] == "p2_name")
        assert_eq(fld["value"], "Asha Patel", "filled value inspected")
        zoom = 2.0
        x0, y0, x1, y1 = fld["rect"]

        def dark_in_field(png_bytes):
            img = Image.open(io.BytesIO(png_bytes)).convert("L")
            crop = img.crop((int(x0 * zoom), int(y0 * zoom), int(x1 * zoom), int(y1 * zoom)))
            return sum(crop.histogram()[:100])

        def render(extra):
            r = client.post(
                "/api/editor/render",
                files={"file": ("f.pdf", filled, "application/pdf")},
                data={"page": fld["page"], "zoom": zoom, **extra},
            )
            assert_eq(r.status_code, 200, "render status")
            return r.content

        normal = dark_in_field(render({}))
        hidden_png = render({"hide_widgets": "1"})
        hidden = dark_in_field(hidden_png)
        assert normal > 50, f"printed field value should render normally (dark px={normal})"
        assert hidden < normal * 0.1, (
            f"hide_widgets render should not draw the field value (normal={normal}, hidden={hidden})"
        )
        # The underlying page itself (labels etc.) must still render.
        whole = Image.open(io.BytesIO(hidden_png)).convert("L")
        assert sum(whole.histogram()[:100]) > 1000, "page content still renders"

    def editor_apply_edits():
        import pymupdf

        data = synth_pdf_bytes()
        search = client.post(
            "/api/editor/search",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"query": "confidential"},
        ).json()
        ops = {
            "fields": {"mytext": "Edited Name", "mycheck": True},
            "annotations": [
                {"type": "text", "page": 0, "rect": [72, 300, 340, 350],
                 "text": "HELLOEDITOR added text", "font_size": 16, "color": "#d92d20"},
                {"type": "draw", "page": 0, "points": [[80, 400], [160, 440], [240, 400]],
                 "color": "#2f4bd7", "width": 3},
                {"type": "highlight", "page": 0, "rect": [120, 85, 220, 108], "color": "#ffe45c"},
                {"type": "rect", "page": 0, "rect": [72, 500, 300, 550], "color": "#177245", "width": 2},
                {"type": "stamp", "page": 0, "rect": [350, 300, 530, 345],
                 "text": "APPROVED", "color": "#177245", "font_size": 20},
                {"type": "redact", "page": 0, "rect": search["matches"][0]["rect"]},
            ],
            "watermark": {"text": "DRAFT", "pages": "all", "font_size": 60, "color": "#b9c2d4"},
        }
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps(ops)},
        )
        assert_eq(r.status_code, 200, f"apply status ({r.text[:200]})")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        text = out[0].get_text() + out[1].get_text()
        assert "HELLOEDITOR" in text, "added text box text baked in"
        assert "confidential" not in text, "redacted word permanently removed"
        assert "DRAFT" in text, "watermark baked in"
        annot_types = {a.type[1] for a in out[0].annots() or []}
        assert {"Highlight", "Square", "FreeText"} <= annot_types, f"annotation types {annot_types}"
        widgets = {w.field_name: w.field_value for w in out[0].widgets()}
        assert_eq(widgets.get("mytext"), "Edited Name", "text field filled by editor")
        assert_eq(widgets.get("mycheck"), "Yes", "checkbox filled by editor")

    def editor_page_ops():
        import pymupdf

        data = synth_pdf_bytes()
        ops = {
            "fields": {"mytext": "Keep Me"},
            "page_order": [1, 0, 0],
            "page_rotations": [0, 90, 0],
        }
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps(ops)},
        )
        assert_eq(r.status_code, 200, "page ops status")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        assert_eq(out.page_count, 3, "reordered+duplicated page count")
        assert_eq([out[i].rotation for i in range(3)], [0, 90, 0], "page rotations applied")
        assert "Second page here" in out[0].get_text(), "page 2 moved first"
        vals = [{w.field_name: w.field_value for w in out[i].widgets()} for i in (1, 2)]
        assert all(v.get("mytext") == "Keep Me" for v in vals), "field value survives reorder+duplicate"
        # identity page_order must NOT break the AcroForm tree (doc.select
        # drops /AcroForm; the editor always sends page_order, even identity)
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"page_order": [0, 1], "fields": {"mytext": "Keep Me"}})},
        )
        assert_eq(r.status_code, 200, "identity order apply status")
        pypdf_fields = PdfReader(io.BytesIO(r.content)).get_fields() or {}
        assert_eq(sorted(pypdf_fields), ["mycheck", "mytext"], "identity order keeps AcroForm fields")
        assert_eq(pypdf_fields["mytext"].get("/V"), "Keep Me", "identity order field value")
        # extraction = page_order subset only
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"page_order": [1]})},
        )
        assert_eq(pymupdf.open(stream=r.content, filetype="pdf").page_count, 1, "extract one page")

    def editor_move_field():
        import pymupdf

        data = synth_pdf_bytes()  # mytext at [100,150,320,172], mycheck at [100,200,122,222]
        ops = {
            "fields": {"mytext": "Moved And Filled"},
            "field_moves": {"mytext": [50, 30], "mycheck": [-20, 10]},
        }
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps(ops)},
        )
        assert_eq(r.status_code, 200, f"move status ({r.text[:200]})")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        widgets = {w.field_name: w for w in out[0].widgets()}
        tr = widgets["mytext"].rect
        assert_eq([round(tr.x0), round(tr.y0), round(tr.x1), round(tr.y1)],
                  [150, 180, 370, 202], "mytext moved by (+50,+30), size preserved")
        assert_eq(widgets["mytext"].field_value, "Moved And Filled", "fill still works with move")
        cr = widgets["mycheck"].rect
        assert_eq([round(cr.x0), round(cr.y0)], [80, 210], "mycheck moved by (-20,+10)")
        # huge delta clamps inside the page instead of pushing the field off it
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_moves": {"mytext": [10000, 10000]}})},
        )
        assert_eq(r.status_code, 200, "clamp move status")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        tr = next(w.rect for w in out[0].widgets() if w.field_name == "mytext")
        assert tr.x1 <= 612 and tr.y1 <= 792, "field clamped inside page"
        assert_eq([round(tr.x1), round(tr.y1)], [612, 792], "field clamped to page corner")
        # unknown field to move is rejected, like unknown fill values
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_moves": {"no_such_field": [1, 1]}})},
        )
        assert_eq(r.status_code, 400, "unknown move field rejected (400)")

    def editor_add_and_resize_fields():
        import pymupdf

        data = synth_pdf_bytes()
        # resize an existing field via 5-element move [dx, dy, dw, dh, page]
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_moves": {"mytext": [10, 5, 40, 6, 0]}})},
        )
        assert_eq(r.status_code, 200, "resize status")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        tr = next(w.rect for w in out[0].widgets() if w.field_name == "mytext")
        assert_eq([round(tr.x0), round(tr.y0), round(tr.x1), round(tr.y1)],
                  [110, 155, 370, 183], "mytext moved+resized")
        # add one field of every kind, with values
        ops = {"new_fields": [
            {"name": "added_name", "kind": "text", "page": 0, "rect": [80, 300, 260, 322], "value": "New Person"},
            {"name": "added_notes", "kind": "text", "multiline": True, "page": 0, "rect": [80, 340, 300, 420], "value": "Line one"},
            {"name": "added_ok", "kind": "checkbox", "page": 0, "rect": [80, 450, 102, 472], "value": True},
            {"name": "added_choice", "kind": "choice", "page": 0, "rect": [80, 500, 220, 524],
             "options": ["Red", "Blue"], "value": "Blue"},
            {"name": "added_radio", "kind": "radio", "page": 1, "rect": [80, 200, 220, 248],
             "options": ["Yes", "No"], "value": "No"},
        ]}
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps(ops)},
        )
        assert_eq(r.status_code, 200, f"add fields status ({r.text[:200]})")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        # Snapshot plain data immediately: PyMuPDF widgets are only valid
        # while their page object lives.
        by_name = {}
        for pno in range(out.page_count):
            page = out[pno]
            for w in page.widgets():
                by_name.setdefault(w.field_name, []).append({
                    "value": w.field_value, "flags": w.field_flags,
                    "choices": list(w.choice_values or []), "on_state": w.on_state(),
                })
        assert_eq(by_name["added_name"][0]["value"], "New Person", "added text value")
        assert by_name["added_notes"][0]["flags"] & 0x1000, "multiline flag set (4096)"
        assert_eq(by_name["added_ok"][0]["value"], "Yes", "added checkbox checked")
        assert_eq(by_name["added_choice"][0]["choices"], ["Red", "Blue"], "added dropdown options")
        assert_eq(by_name["added_choice"][0]["value"], "Blue", "added dropdown value")
        radios = by_name["added_radio"]
        assert_eq(len(radios), 2, "radio group has one widget per option")
        assert_eq(sorted(r["on_state"] for r in radios), ["No", "Yes"], "radio export values")
        assert_eq({r["value"] for r in radios if r["value"] != "Off"}, {"No"}, "radio preselected option")
        # duplicate name against an existing field is rejected
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"new_fields": [
                {"name": "mytext", "kind": "text", "page": 0, "rect": [10, 10, 100, 32]}]})},
        )
        assert_eq(r.status_code, 400, "duplicate new field name rejected (400)")

    def editor_field_styles():
        import pymupdf

        data = synth_pdf_bytes()
        # inspect now reports widget style info
        r = client.post(
            "/api/editor/inspect",
            files={"file": ("x.pdf", data, "application/pdf")},
        )
        assert_eq(r.status_code, 200, "inspect-with-styles status")
        f0 = r.json()["fields"][0]
        assert "font_size" in f0 and "text_color" in f0 and "border_color" in f0, "inspect includes style fields"
        # restyle + fill in one apply
        ops = {
            "fields": {"mytext": "Styled"},
            "field_styles": {"mytext": {"font_size": 16, "text_color": "#ff0000", "border_color": "#00ff00"}},
        }
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps(ops)},
        )
        assert_eq(r.status_code, 200, f"style apply status ({r.text[:200]})")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        page = out[0]
        w = next(x for x in page.widgets() if x.field_name == "mytext")
        assert_eq(round(float(w.text_fontsize)), 16, "font size applied")
        assert_eq([round(c) for c in w.text_color], [1, 0, 0], "text colour applied")
        assert_eq([round(c) for c in w.border_color], [0, 1, 0], "border colour applied")
        assert_eq(w.field_value, "Styled", "fill still works with styles")
        # new field created with a preset style
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"new_fields": [
                {"name": "styled_new", "kind": "text", "page": 0, "rect": [80, 600, 260, 626],
                 "font_size": 9, "text_color": "#0000ff", "value": "hi"}]})},
        )
        assert_eq(r.status_code, 200, "styled new field status")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        page = out[0]
        w = next(x for x in page.widgets() if x.field_name == "styled_new")
        assert_eq(round(float(w.text_fontsize)), 9, "new field font size preset")
        assert_eq([round(c) for c in w.text_color], [0, 0, 1], "new field text colour preset")
        # unknown style target rejected
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_styles": {"no_such": {"font_size": 9}}})},
        )
        assert_eq(r.status_code, 400, "unknown style field rejected (400)")

    def editor_rename_delete_fields():
        import pymupdf

        data = synth_pdf_bytes()
        # rename + fill + move under the NEW name in one apply
        ops = {
            "field_renames": {"mytext": "renamed_text"},
            "fields": {"renamed_text": "Renamed Value"},
            "field_moves": {"renamed_text": [5, 5]},
        }
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps(ops)},
        )
        assert_eq(r.status_code, 200, f"rename apply status ({r.text[:200]})")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        page = out[0]
        widgets = {w.field_name: w for w in page.widgets()}
        assert "renamed_text" in widgets and "mytext" not in widgets, "field renamed in PDF"
        assert_eq(widgets["renamed_text"].field_value, "Renamed Value", "fill by new name works")
        assert_eq(round(widgets["renamed_text"].rect.x0), 105, "move by new name works")
        # delete the checkbox field entirely
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_deletes": ["mycheck"]})},
        )
        assert_eq(r.status_code, 200, "delete apply status")
        out = pymupdf.open(stream=r.content, filetype="pdf")
        page = out[0]
        names = [w.field_name for w in page.widgets()]
        assert_eq(names, ["mytext"], "deleted field gone, other field kept")
        # rename onto an existing name + unknown delete are rejected
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_renames": {"mytext": "mycheck"}})},
        )
        assert_eq(r.status_code, 400, "rename onto existing name rejected (400)")
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"field_deletes": ["no_such_field"]})},
        )
        assert_eq(r.status_code, 400, "unknown delete rejected (400)")

    def editor_merge_and_errors():
        import pymupdf

        data = synth_pdf_bytes()
        r = client.post(
            "/api/editor/merge",
            files={"file": ("a.pdf", data, "application/pdf"),
                   "extra": ("b.pdf", data, "application/pdf")},
        )
        assert_eq(r.status_code, 200, "merge status")
        assert_eq(pymupdf.open(stream=r.content, filetype="pdf").page_count, 4, "merged page count")
        r = client.post(
            "/api/editor/inspect",
            files={"file": ("x.pdf", b"not a pdf at all", "application/pdf")},
        )
        assert_eq(r.status_code, 400, "non-PDF rejected (400)")
        r = client.post(
            "/api/editor/apply",
            files={"file": ("x.pdf", data, "application/pdf")},
            data={"operations": json.dumps({"fields": {"no_such_field": "x"}})},
        )
        assert_eq(r.status_code, 400, "unknown editor field rejected (400)")

    def editor_ui_served():
        r = client.get("/")
        assert_eq(r.status_code, 200, "index status")
        assert 'href="/editor.html"' in r.text, "index links to the standalone editor page"
        assert 'id="viewEditor"' not in r.text, "editor is no longer embedded in index"
        r = client.get("/editor.html")
        assert_eq(r.status_code, 200, "standalone editor page status")
        assert 'id="viewEditor"' in r.text, "standalone editor view present"
        assert 'id="edAddFieldBtn"' in r.text, "sidebar has the Add field controls"
        assert 'id="edDownloadBtn"' in r.text, "sidebar has the download action"
        assert 'id="edRightSidebar"' in r.text, "Pages live in the right sidebar"
        assert 'id="edLeftResize"' in r.text and 'id="edCollapseLeftBtn"' in r.text, "left sidebar is resizable/collapsible"
        assert 'id="edRightResize"' in r.text and 'id="edCollapseRightBtn"' in r.text, "right sidebar is resizable/collapsible"
        assert 'id="edPrintPreviewBtn"' in r.text and 'id="edPrintPreviewModal"' in r.text, "print preview controls present"
        assert 'id="edCanvasZoomIn"' in r.text and 'id="edCanvasZoomLabel"' in r.text, "floating canvas zoom toolbar present"
        r = client.get("/editor.js")
        assert_eq(r.status_code, 200, "editor.js served")
        assert "/api/editor/apply" in r.text, "editor.js talks to the apply endpoint"
        assert "new_fields" in r.text, "editor.js sends new_fields on save"
        assert "bindSidebarResize" in r.text, "editor.js implements sidebar resizing"
        assert "openPrintPreview" in r.text and "printPdfBlob" in r.text, "editor.js implements print preview + print"
        assert "pdf.min.mjs" in r.text, "editor renders pages client-side with vendored PDF.js"
        assert "ensureWindow" in r.text, "editor virtualizes the page list"
        assert "pinchPointers" in r.text, "editor handles touch pinch zoom"
        r = client.get("/vendor/pdf.min.mjs")
        assert_eq(r.status_code, 200, "vendored pdf.js main module served")
        r = client.get("/vendor/pdf.worker.min.mjs")
        assert_eq(r.status_code, 200, "vendored pdf.js worker served")
        r = client.get("/editor.js")
        assert "activeElement.blur()" in r.text, "clicking the page outside a field drops its focus"
        assert 'get("open") === "filled"' in r.text, "editor auto-loads the filled PDF when opened with ?open=filled"
        r = client.get("/styles.css")
        assert_eq(r.status_code, 200, "styles.css served")
        assert "body.standalone-editor .topbar-inner" in r.text, "editor topbar is full-width"
        assert "100dvh - var(--topbar-h) - 48px" in r.text, "editor canvas fills the remaining viewport height"
        assert "100dvh - 330px" not in r.text, "old fixed 330px canvas reservation removed"
        assert ".ed-field.is-moved .ed-field-grip { display: block; }" not in r.text, "moved fields don't keep handles on show"
        assert ".ed-field.is-moved .ed-field-input:focus" in r.text, "focused moved fields get the focus styling"
        r = client.get("/app.js")
        assert_eq(r.status_code, 200, "app.js served")
        assert "saveLastFilledToIdb" in r.text, "filler hands the filled PDF to the editor via IndexedDB"
        assert "open=filled" in r.text, "filler opens the editor with the filled PDF on PDF Editor click"
        assert "checkEditorHandoff" in r.text, "filler retains PDF Editor changes on return"
        r = client.get("/editor.js")
        assert "publishEditorHandoff" in r.text, "editor publishes changes back to the filler"
        assert "publishEditorHandoff({})" in r.text, "autosave publishes values back without needing a download"

    for name, fn in [
        ("health", health_ok),
        ("schema matches PDF fields (59, pages resolved)", schema_ok),
        ("UI served at /", ui_served),
        ("POST /api/fill sets PDF field values", fill_ok),
        ("POST /api/fill accepts flat dict too", flat_dict_ok),
        ("unknown field names rejected (400)", unknown_rejected),
        ("flatten=True keeps values", flatten_ok),
        ("CLI fill_pdf.py produces filled PDF", cli_ok),
        ("editor: inspect template (8 pages, 59 fields)", editor_inspect_template),
        ("editor: render page PNG + search text", editor_render_and_search),
        ("editor: hide_widgets render excludes printed field values", editor_render_hides_widget_appearances),
        ("editor: text/draw/highlight/stamp/redact/fields/watermark", editor_apply_edits),
        ("editor: reorder/duplicate/rotate/extract pages", editor_page_ops),
        ("editor: move form fields (+fill, clamp, unknown rejected)", editor_move_field),
        ("editor: resize fields + add text/multiline/checkbox/choice/radio", editor_add_and_resize_fields),
        ("editor: field styles (inspect + apply + new-field presets)", editor_field_styles),
        ("editor: rename + delete native fields", editor_rename_delete_fields),
        ("editor: merge PDFs + reject bad input", editor_merge_and_errors),
        ("editor: UI tab + editor.js served", editor_ui_served),
    ]:
        check(name, fn)

    print("\nAll tests passed." if failures == 0 else f"\n{failures} test(s) FAILED.")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
