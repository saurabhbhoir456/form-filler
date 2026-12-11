"""Browser E2E tests for the Form Filler + PDF Editor app (Playwright).

Run:  python e2e_test.py
Requires: pip install playwright && playwright install chromium

This drives a real Chromium through the same flows that were previously
checked manually: fill the form -> open the PDF Editor with the filled
PDF -> edit/move a field -> download -> changes retained back in the
Form Filler -> continuous/virtualized scrolling -> textbox undo/redo ->
print preview -> custom-template mode. Starts the app server itself on
port 8000 if one is not already running (and leaves a pre-existing
server alone).

Style mirrors test_app.py: plain checks, PASS/FAIL lines, exit code.
"""
from __future__ import annotations

import contextlib
import io
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
BASE_URL = "http://127.0.0.1:8000"
sys.path.insert(0, str(BASE_DIR))


def assert_eq(a, b, msg):
    if a != b:
        raise AssertionError(f"{msg}: {a!r} != {b!r}")


def wait_health(timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(BASE_URL + "/api/health", timeout=2) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.3)
    return False


@contextlib.contextmanager
def running_server():
    """Reuse a server on :8000 if one is already up; otherwise spawn our own."""
    if wait_health(2):
        yield
        return
    proc = subprocess.Popen(
        [sys.executable, "main.py"], cwd=BASE_DIR,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        if not wait_health(30):
            raise RuntimeError("app server did not start within 30s")
        yield
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def main() -> int:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright is not installed. Run: pip install playwright && playwright install chromium")
        return 2

    failures = 0

    def check(name, fn):
        nonlocal failures
        try:
            fn()
            print(f"PASS  {name}")
        except Exception as exc:
            failures += 1
            print(f"FAIL  {name}: {exc}")

    try:
        with running_server(), sync_playwright() as pw:
            browser = pw.chromium.launch()
            context = browser.new_context(
                viewport={"width": 1600, "height": 950}, accept_downloads=True,
            )
            context.set_default_timeout(20_000)
            filler = context.new_page()
            holder: dict = {}

            def filler_fill():
                filler.goto(BASE_URL + "/")
                filler.wait_for_selector('[data-field="p1_applicant_name"]')
                filler.fill('[data-field="p1_applicant_name"]', "E2E Filler")
                # sync groups copy the name to its 9 other slots
                assert_eq(
                    filler.locator("#filledCount").inner_text().strip(),
                    "10 of 59 filled", "sync-group fill count",
                )

            def editor_opens_filled():
                with context.expect_page(timeout=20_000) as page_info:
                    filler.click("#tabEditor")
                editor = page_info.value
                holder["editor"] = editor
                editor.wait_for_function(
                    "() => document.querySelector('#edFileMeta')?.textContent.includes('Filled_Form')"
                )
                assert_eq(
                    editor.locator(".ed-field-input").first.input_value(),
                    "E2E Filler", "filled value visible in editor field overlay",
                )

            def editor_edit_move_download():
                from pypdf import PdfReader

                editor = holder["editor"]
                editor.locator(".ed-field-input").first.fill("After Editor")
                # hover the field so its grip handle appears, then drag it +36px
                field = editor.locator(".ed-field").first
                box = field.bounding_box()
                assert box is not None, "field has a bounding box"
                editor.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                grip = field.locator(".ed-field-grip")
                grip_box = grip.bounding_box()
                assert grip_box is not None, "grip visible on hover"
                gx, gy = grip_box["x"] + 5, grip_box["y"] + 5
                x_before = box["x"]
                editor.mouse.move(gx, gy)
                editor.mouse.down()
                editor.mouse.move(gx + 36, gy, steps=5)
                editor.mouse.up()
                editor.wait_for_function(
                    f"() => document.querySelector('.ed-field') && "
                    f"Math.abs(document.querySelector('.ed-field').getBoundingClientRect().x - {x_before}) > 20"
                )
                with editor.expect_download(timeout=20_000) as dl_info:
                    editor.click("#edDownloadBtn")
                with tempfile.TemporaryDirectory() as tmp:
                    path = Path(tmp) / "edited.pdf"
                    dl_info.value.save_as(str(path))
                    fields = PdfReader(str(path)).get_fields() or {}
                    assert_eq(fields["p1_applicant_name"]["/V"], "After Editor", "edited value baked in")
                    # field was moved right: compare widget rects via PyMuPDF
                    # (pypdf annots don't carry /T directly — it lives on the
                    # parent field dict)
                    import pymupdf
                    orig = pymupdf.open(str(BASE_DIR / "Perfect_Editable_Form1_fixed.pdf"))
                    edited = pymupdf.open(str(path))
                    try:
                        ow = next(w for w in orig[0].widgets() if w.field_name == "p1_applicant_name")
                        ew = next(w for w in edited[0].widgets() if w.field_name == "p1_applicant_name")
                        moved = ew.rect.x0 > ow.rect.x0 + 10
                        detail = f"field moved right ({ow.rect.x0} -> {ew.rect.x0})"
                    finally:
                        orig.close()
                        edited.close()  # release file handles before tmp cleanup (Windows locking)
                    assert moved, detail

            def filler_retains_changes():
                filler.bring_to_front()
                filler.wait_for_function(
                    "() => document.querySelector('#templateMeta')?.textContent.includes('_edited')",
                    timeout=20_000,
                )
                assert_eq(
                    filler.locator('[data-field="p1_applicant_name"]').input_value(),
                    "After Editor", "editor value retained in filler",
                )
                assert "custom template" in filler.locator("#templateMeta").inner_text(), (
                    "edited PDF loaded as template (layout retained)"
                )

            def filler_retains_unsaved_edits():
                # Edit a field in the editor WITHOUT downloading: the
                # autosave publish must retain it in the Form Filler.
                editor = holder["editor"]
                editor.locator(
                    '.ed-page-slot[data-idx="1"] .ed-field[data-field-key="p2_name"] .ed-field-input'
                ).fill("Autosaved Name")
                editor.wait_for_timeout(1800)  # value-commit + autosave publish debounce
                filler.bring_to_front()
                filler.wait_for_function(
                    "() => document.querySelector('[data-field=\"p2_name\"]')?.value === 'Autosaved Name'",
                    timeout=15_000,
                )

            def textbox_undo_redo():
                editor = holder["editor"]
                editor.click('[data-tool="text"]')
                wrap = editor.locator('.ed-page-slot[data-idx="0"] .ed-page-wrap')
                wrap.click(position={"x": 150, "y": 180})
                ta = editor.locator('.ed-page-slot[data-idx="0"] .ed-text-input')
                ta.wait_for(state="visible")
                editor.keyboard.type("E2E NOTE")
                editor.wait_for_function(
                    "() => document.querySelector('.ed-text-input')?.value.includes('E2E NOTE')"
                )
                editor.wait_for_timeout(900)  # let the value-commit debounce land
                editor.keyboard.press("Control+z")
                editor.wait_for_function(
                    "() => document.querySelector('.ed-text-input') && document.querySelector('.ed-text-input').value === ''"
                )
                editor.keyboard.press("Control+z")
                editor.wait_for_function(
                    "() => document.querySelectorAll('.ed-text-input').length === 0"
                )
                editor.keyboard.press("Control+Shift+z")
                editor.wait_for_function(
                    "() => document.querySelectorAll('.ed-text-input').length === 1"
                )

            def continuous_virtualized():
                editor = holder["editor"]
                slots = editor.locator(".ed-page-slot").count()
                assert_eq(slots, 8, "all page slots present")
                rendered = editor.locator(".ed-page-wrap").count()
                assert rendered < slots, f"only a window of pages rendered ({rendered}/{slots})"
                editor.evaluate(
                    "() => document.querySelector('.ed-page-slot[data-idx=\"7\"]').scrollIntoView({block:'center'})"
                )
                editor.wait_for_function(
                    "() => document.querySelector('#edPageLabel')?.textContent.includes('Page 8')"
                )
                assert editor.locator('.ed-page-slot[data-idx="7"] .ed-page-wrap').count() == 1, (
                    "last page rendered after scrolling there"
                )

            def print_preview():
                editor = holder["editor"]
                # The virtualization check left the editor on the last page:
                # the preview must open showing that page, not page 1.
                editor.click("#edPrintPreviewBtn")
                editor.wait_for_selector("#edPrintPreviewModal", state="visible")
                editor.wait_for_function(
                    "() => document.querySelectorAll('#edPrintPreviewPages img').length === 8 "
                    "&& [...document.querySelectorAll('#edPrintPreviewPages img')].every(i => i.complete && i.naturalWidth > 0)",
                    timeout=30_000,
                )
                editor.wait_for_function(
                    "() => { const b = document.querySelector('#edPrintPreviewPages'); "
                    "const s = document.querySelectorAll('.ed-print-page')[7]; if (!b || !s) return false; "
                    "const br = b.getBoundingClientRect(), sr = s.getBoundingClientRect(); "
                    "return b.scrollTop > 100 && sr.top >= br.top - 10 && sr.top < br.top + 250; }",
                    timeout=10_000,
                )
                editor.keyboard.press("Escape")
                editor.wait_for_selector("#edPrintPreviewModal", state="hidden")

            def canvas_zoom():
                editor = holder["editor"]
                editor.locator('.ed-thumb[data-idx="2"]').click()  # go to page 3
                editor.wait_for_function(
                    "() => document.querySelector('#edPageLabel')?.textContent.includes('Page 3')"
                )
                editor.locator("#edCanvasZoomIn").click()
                editor.wait_for_function(
                    "() => document.querySelector('#edCanvasZoomLabel')?.textContent === '115%'"
                )
                # anchored zoom keeps the same page centred
                assert "Page 3" in editor.locator("#edPageLabel").inner_text()
                # Ctrl+wheel zooms further, still anchored on page 3
                box = editor.locator("#edPageScroller").bounding_box()
                editor.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                editor.keyboard.down("Control")
                editor.mouse.wheel(0, -300)
                editor.keyboard.up("Control")
                editor.wait_for_function(
                    "() => parseInt(document.querySelector('#edCanvasZoomLabel').textContent) > 115"
                )
                assert "Page 3" in editor.locator("#edPageLabel").inner_text()
                # % label resets to fit width
                editor.locator("#edCanvasZoomLabel").click()
                editor.wait_for_function(
                    "() => document.querySelector('#edCanvasZoomLabel')?.textContent === '100%'"
                )

            def custom_template_mode():
                filler.bring_to_front()
                filler.set_input_files(
                    "#customTemplateInput",
                    str(BASE_DIR / "Perfect_Editable_Form1_fixed.pdf"),
                )
                try:
                    filler.wait_for_function(
                        "() => document.querySelector('#templateMeta')?.textContent.includes('custom template')"
                    )
                except Exception as exc:
                    raise AssertionError(
                        f"custom template meta never appeared (meta={filler.locator('#templateMeta').inner_text()!r}, "
                        f"status={filler.locator('#statusBox').inner_text()!r}): {exc}"
                    ) from exc
                assert_eq(filler.locator("[data-field]").count(), 59, "custom form built with 59 fields")
                filler.click("#backToBuiltinBtn")
                filler.wait_for_function(
                    "() => !document.querySelector('#templateMeta')?.textContent.includes('custom template')"
                )

            for name, fn in [
                ("filler loads and sync-fills applicant group", filler_fill),
                ("PDF Editor opens with the filled PDF", editor_opens_filled),
                ("editor edits field value, moves field, downloads baked PDF", editor_edit_move_download),
                ("filler retains editor changes (values + layout)", filler_retains_changes),
                ("filler retains unsaved editor edits (autosave handoff)", filler_retains_unsaved_edits),
                ("textbox create + Ctrl+Z undo / Ctrl+Shift+Z redo", textbox_undo_redo),
                ("continuous scroll is virtualized (window of pages)", continuous_virtualized),
                ("print preview renders all pages, Esc closes", print_preview),
                ("canvas zoom toolbar + anchored Ctrl-wheel zoom", canvas_zoom),
                ("custom template builds a form from any PDF fields", custom_template_mode),
            ]:
                check(name, fn)
            browser.close()
    except Exception as exc:
        print(f"FAIL  harness: {exc}")
        failures += 1

    print("\nAll E2E tests passed." if failures == 0 else f"\n{failures} E2E test(s) FAILED.")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
