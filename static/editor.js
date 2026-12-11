/* PDF Editor UI (second tab): opens any PDF, renders pages via
   /api/editor/render, draws movable text boxes / freehand / highlights /
   shapes / stamps / redactions over the page image, fills the PDF's own
   form fields, searches & redacts text, manages pages (reorder / rotate /
   duplicate / delete / merge / extract), then POSTs everything to
   /api/editor/apply which bakes it into a new PDF on the server.
   All coordinates in state are PDF points (top-left origin). */
"use strict";

(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round2 = (v) => Math.round(v * 100) / 100;
  const SVGNS = "http://www.w3.org/2000/svg";

  const view = $("#viewEditor");
  if (!view) return;

  const S = {
    file: null,            // Blob/File of the currently open PDF
    fileName: "document.pdf",
    docInfo: null,         // {page_count, pages:[{width,height,rotation}], fields:[...]}
    pages: [],             // display order: [{orig, rotation, include}]
    current: 0,            // index into S.pages
    zoomFactor: 1,         // 1 = fit mode base size
    zoomMode: "fit-width", // "fit-width" | "fit-page"
    scale: 1,              // px per PDF point (uniform across all pages)
    fieldStyles: {},       // existing field name -> {font_size, text_color, border_color}
    fieldRenames: {},      // original field name -> current name (native fields)
    fieldDeletes: [],      // original field names marked for deletion
    activeField: null,     // last interacted field {f, isNew, holder, getRect, setRect}
    history: null,         // {stack: [snapshotJson], index} undo/redo timeline
    tool: "select",
    annotations: [],       // editor items, server ops format + id
    fieldsValues: {},      // field name -> current value
    fieldRects: {},        // field name -> current [x0,y0,x1,y1] in points (after user moves)
    fieldMoves: {},        // field name -> [dx, dy, dw, dh, page] vs the PDF's original rect
    newFields: [],         // user-added fields: [{id,name,kind,page,rect,origRect,options,value,multiline,moved}]
    idbLastFilled: null,   // last filled PDF loaded from IndexedDB (standalone page)
    selectedId: null,
    searchMatches: [],     // all server matches [{page, rect}]
    searchCursor: -1,      // index into filtered matches
    renderCache: new Map(),
    renderUrls: [],
    previewBlob: null,     // cached edited-PDF blob for print preview/print
    previewUrls: [],       // object URLs of preview page images (revoked on close)
    renderSeq: 0,
    dragIndex: null,
  };
  let annSeq = 0;
  const nextAnnId = () => "ann" + ++annSeq;

  const pagesCol = $("#edPagesCol");

  /* ---------- small helpers ---------- */
  function setStatus(kind, msg) {
    const box = $("#edStatus");
    if (!msg) { box.hidden = true; box.textContent = ""; return; }
    box.hidden = false;
    box.className = "status-box " + kind;
    box.textContent = msg;
  }

  function edToast(msg) {
    try { if (typeof window.toast === "function") window.toast(msg); } catch (_) { /* ignore */ }
  }

  async function errorDetail(res) {
    try { return (await res.json()).detail || `Server error (${res.status})`; }
    catch (_) { return `Server error (${res.status})`; }
  }

  function showError(err, prefix = "Something went wrong") {
    setStatus("error", `${prefix}: ${err.message || err}`);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function baseName() {
    return (S.fileName || "document.pdf").replace(/\.pdf$/i, "") || "document";
  }

  function currentEntry() { return S.pages[S.current] || null; }
  function currentPageInfo() {
    const entry = currentEntry();
    return entry ? S.docInfo.pages[entry.orig] : null;
  }

  function settings() {
    const fontSize = clamp(parseFloat($("#edFontSize").value) || 14, 6, 120);
    const width = clamp(parseFloat($("#edStroke").value) || 2, 0.5, 24);
    return { color: $("#edColor").value || "#2f4bd7", fontSize, width };
  }

  function updateAnnCount() {
    const n = S.annotations.length;
    $("#edAnnCount").textContent = `${n} edit${n === 1 ? "" : "s"}`;
    $("#edDeleteAnnBtn").disabled = !S.selectedId;
    updateUndoBtns();
  }

  function updateNavLabels() {
    const total = S.pages.length;
    $("#edPageLabel").textContent = S.file
      ? `Page ${total ? S.current + 1 : 0} of ${total}`
      : "No page";
    $("#edZoomLabel").textContent = `${Math.round(S.zoomFactor * 100)}%`;
    const czl = $("#edCanvasZoomLabel");
    if (czl) czl.textContent = `${Math.round(S.zoomFactor * 100)}%`;
    $("#edPrevPage").disabled = !S.file || S.current <= 0;
    $("#edNextPage").disabled = !S.file || S.current >= total - 1;
    const multi = total > 1;
    for (const id of ["#edMoveLeftBtn", "#edMoveRightBtn", "#edRotateBtn", "#edDuplicateBtn", "#edDeletePageBtn"]) {
      $(id).disabled = !S.file || (id === "#edDeletePageBtn" ? !multi : false);
    }
    $("#edMoveLeftBtn").disabled = !S.file || S.current <= 0;
    $("#edMoveRightBtn").disabled = !S.file || S.current >= total - 1;
  }

  function infoForWrap(wrapEl) {
    return S.docInfo ? S.docInfo.pages[Number(wrapEl.dataset.orig)] : null;
  }
  function displayIdxForOrig(orig) {
    return S.pages.findIndex((p) => p.orig === orig);
  }
  function getPt(e, wrapEl) {
    const wEl = wrapEl || (e.target && e.target.closest ? e.target.closest(".ed-page-wrap") : null);
    if (!wEl) return { x: 0, y: 0 };
    const info = infoForWrap(wEl);
    const r = wEl.getBoundingClientRect();
    if (!info) return { x: 0, y: 0 };
    return {
      x: clamp((e.clientX - r.left) / S.scale, 0, info.width),
      y: clamp((e.clientY - r.top) / S.scale, 0, info.height),
    };
  }

  /* ---------- server calls ---------- */
  /* ---------- client-side rendering with vendored PDF.js ----------
     Pages render locally from the already-open blob — no per-page upload
     of the whole PDF (which also avoids request-size limits on hosted
     deployments). The server endpoint remains as a fallback. */
  async function loadPdfJs() {
    if (!S.pdfJsPromise) {
      S.pdfJsPromise = (async () => {
        const lib = await import("/vendor/pdf.min.mjs");
        lib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
        return lib;
      })();
    }
    return S.pdfJsPromise;
  }
  async function loadPdfJsDocFor(blob) {
    if (S.clientDoc && S.clientDocBlob === blob) return { lib: S.pdfJsLib, doc: S.clientDoc };
    if (S.clientDocPromise && S.clientDocBlob === blob) return S.clientDocPromise;
    S.clientDocBlob = blob;
    S.clientDocPromise = (async () => {
      const lib = await loadPdfJs();
      const data = await blob.arrayBuffer();
      const doc = await lib.getDocument({ data }).promise;
      S.pdfJsLib = lib;
      S.clientDoc = doc;
      return { lib, doc };
    })();
    return S.clientDocPromise;
  }
  async function renderPdfJsPage(lib, doc, pageIndex, zoom, hideWidgets) {
    const page = await doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: zoom });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvasContext: ctx,
      viewport,
      annotationMode: hideWidgets ? lib.AnnotationMode.DISABLE : lib.AnnotationMode.ENABLE,
    }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error("Page render produced no image");
    return blob;
  }
  async function renderRequest(origPage, zoom, hideWidgets = false) {
    /* hideWidgets: leave form-field appearances out of the page image —
       the field overlays drawn on top already show each value, so
       rendering them too would double every filled value (and moved
       fields would ghost at their original position). */
    const key = `${origPage}@${Math.round(zoom * 100)}${hideWidgets ? ":nowidgets" : ""}`;
    if (S.renderCache.has(key)) return S.renderCache.get(key);
    const promise = (async () => {
      try {
        const { lib, doc } = await loadPdfJsDocFor(S.file);
        const blob = await renderPdfJsPage(lib, doc, origPage, zoom, hideWidgets);
        const url = URL.createObjectURL(blob);
        S.renderUrls.push(url);
        return url;
      } catch (_) {
        const form = new FormData();
        form.append("file", S.file, S.fileName);
        form.append("page", String(origPage));
        form.append("zoom", String(zoom));
        if (hideWidgets) form.append("hide_widgets", "1");
        const res = await fetch("/api/editor/render", { method: "POST", body: form });
        if (!res.ok) throw new Error(await errorDetail(res));
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        S.renderUrls.push(url);
        return url;
      }
    })();
    S.renderCache.set(key, promise);
    return promise;
  }

  async function postApply(ops) {
    const form = new FormData();
    form.append("file", S.file, S.fileName);
    form.append("operations", JSON.stringify(ops));
    const res = await fetch("/api/editor/apply", { method: "POST", body: form });
    if (!res.ok) throw new Error(await errorDetail(res));
    return res.blob();
  }

  function resetRenderCache() {
    for (const u of S.renderUrls) { try { URL.revokeObjectURL(u); } catch (_) { /* ignore */ } }
    S.renderCache.clear();
    S.renderUrls = [];
    try { S.clientDoc?.destroy?.(); } catch (_) { /* ignore */ }
    S.clientDoc = null;
    S.clientDocBlob = null;
    S.clientDocPromise = null;
  }

  /* ---------- undo/redo history + session autosave ----------
     History is a timeline of JSON snapshots of the editable state;
     commitHistory() appends the state after a mutation (truncating any
     redo tail). Autosave mirrors the same snapshot plus the PDF blob
     itself into IndexedDB so a closed/reloaded tab can offer to resume. */
  const HISTORY_LIMIT = 60;
  let autosaveTimer = null;
  let valueCommitTimer = null;

  function snapshotState() {
    return JSON.stringify({
      annotations: S.annotations, fieldsValues: S.fieldsValues,
      fieldRects: S.fieldRects, fieldMoves: S.fieldMoves,
      fieldStyles: S.fieldStyles, fieldRenames: S.fieldRenames, fieldDeletes: S.fieldDeletes,
      newFields: S.newFields,
      pages: S.pages, current: S.current, selectedId: S.selectedId,
    });
  }
  function updateUndoBtns() {
    const h = S.history;
    const undo = $("#edUndoBtn");
    if (undo) undo.disabled = !(h && h.index > 0);
    const redo = $("#edRedoBtn");
    if (redo) redo.disabled = !(h && h.index < h.stack.length - 1);
  }
  function commitHistory() {
    if (!S.file) return;
    if (!S.history) S.history = { stack: [], index: -1 };
    const h = S.history;
    const snap = snapshotState();
    if (h.stack[h.index] === snap) return;
    h.stack = h.stack.slice(0, h.index + 1);
    h.stack.push(snap);
    if (h.stack.length > HISTORY_LIMIT) h.stack.shift();
    h.index = h.stack.length - 1;
    S.previewBlob = null; // edits changed: any cached print preview is stale
    updateUndoBtns();
    scheduleAutosave();
  }
  function scheduleValueCommit() {
    clearTimeout(valueCommitTimer);
    valueCommitTimer = setTimeout(commitHistory, 700);
  }
  function initHistory() {
    S.history = { stack: [snapshotState()], index: 0 };
    updateUndoBtns();
  }
  function applySnapshot(json) {
    const s = JSON.parse(json);
    S.annotations = s.annotations || [];
    S.fieldsValues = s.fieldsValues || {};
    S.fieldRects = s.fieldRects || {};
    S.fieldMoves = s.fieldMoves || {};
    S.fieldStyles = s.fieldStyles || {};
    S.fieldRenames = s.fieldRenames || {};
    S.fieldDeletes = Array.isArray(s.fieldDeletes) ? s.fieldDeletes : [];
    S.newFields = s.newFields || [];
    if (Array.isArray(s.pages) && s.pages.length) S.pages = s.pages;
    S.current = clamp(s.current || 0, 0, Math.max(0, S.pages.length - 1));
    S.selectedId = s.selectedId || null;
    S.activeField = null;
    hideFieldProps();
  }
  function afterStateRestore() {
    buildPageSlots();
    renderThumbs();
    updateResetFieldsBtn();
    updateNavLabels();
    updateUndoBtns();
    scheduleAutosave();
  }
  function undoHistory() {
    const h = S.history;
    if (!h || h.index <= 0) return;
    syncTextareas();
    h.stack[h.index] = snapshotState();
    h.index--;
    applySnapshot(h.stack[h.index]);
    afterStateRestore();
  }
  function redoHistory() {
    const h = S.history;
    if (!h || h.index >= h.stack.length - 1) return;
    syncTextareas();
    h.stack[h.index] = snapshotState();
    h.index++;
    applySnapshot(h.stack[h.index]);
    afterStateRestore();
  }
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(saveSession, 600);
  }
  function saveSession() {
    if (!S.file || !S.docInfo) return;
    const record = {
      file: S.file, fileName: S.fileName, docInfo: S.docInfo,
      fromFiller: !!S.fromFiller,
      state: JSON.parse(snapshotState()), ts: Date.now(),
    };
    void (async () => {
      await idbPut("editorSession", record);
      // Publish current values back to the Form Filler as you edit, so
      // switching back retains them even without Download. The edited
      // PDF blob (layout changes) is published on Download / ← Form Filler.
      if (editorOriginFromFiller()) await publishEditorHandoff({});
    })();
  }
  function idbLoadSession() {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open("formfiller", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          try {
            const get = req.result.transaction("kv", "readonly").objectStore("kv").get("editorSession");
            get.onsuccess = () => resolve(get.result || null);
            get.onerror = () => resolve(null);
          } catch (_) { resolve(null); }
        };
      } catch (_) { resolve(null); }
    });
  }
  function clearSavedSession() {
    try {
      const req = indexedDB.open("formfiller", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => {
        try { req.result.transaction("kv", "readwrite").objectStore("kv").delete("editorSession"); } catch (_) { /* ignore */ }
      };
    } catch (_) { /* ignore */ }
  }

  function idbPut(key, value) {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open("formfiller", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onerror = () => resolve(false);
        req.onsuccess = () => {
          try {
            const tx = req.result.transaction("kv", "readwrite");
            tx.objectStore("kv").put(value, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
          } catch (_) { resolve(false); }
        };
      } catch (_) { resolve(false); }
    });
  }
  function editorOriginFromFiller() {
    return !!S.fromFiller
      || new URLSearchParams(location.search).get("open") === "filled"
      || S.fileName === "Perfect_Editable_Form1_fixed.pdf";
  }
  /* Publish editor changes back to the Form Filler tab: current field
     values always; the edited PDF blob too when layout-level changes
     (moves/resizes/styles/added fields/page order) should be retained
     by loading it there as a custom template. */
  async function publishEditorHandoff({ editedBlob = null, editedName = null } = {}) {
    syncTextareas();
    const hasLayoutChanges = Object.keys(S.fieldMoves || {}).length > 0
      || (S.newFields || []).length > 0
      || Object.keys(S.fieldStyles || {}).length > 0
      || Object.keys(S.fieldRenames || {}).length > 0
      || (S.fieldDeletes || []).length > 0
      || S.pages.some((p, i) => p.orig !== i || p.rotation);
    const payload = {
      values: { ...S.fieldsValues },
      editedBlob,
      editedName: editedName || S.fileName,
      fromFiller: editorOriginFromFiller(),
      hasLayoutChanges,
      ts: Date.now(),
    };
    await idbPut("editorHandoff", payload);
    if (editedBlob) await idbPut("lastFilled", { blob: editedBlob, name: payload.editedName, ts: Date.now() });
    try { new BroadcastChannel("formfiller.lastfilled").postMessage("editor-handoff"); } catch (_) { /* ignore */ }
    return payload;
  }

  /* ---------- loading a PDF ---------- */
  async function loadFile(blob, filename, restored = null, opts = {}) {
    resetRenderCache();
    S.file = blob;
    S.fileName = filename || "document.pdf";
    S.docInfo = null;
    S.pages = [];
    S.annotations = [];
    S.fieldsValues = {};
    S.fieldRects = {};
    S.fieldMoves = {};
    S.fieldStyles = {};
    S.fieldRenames = {};
    S.fieldDeletes = [];
    S.newFields = [];
    S.activeField = null;
    S.history = null;
    S.previewBlob = null;
    S.fromFiller = !!opts.fromFiller || !!restored?.fromFiller;
    hideFieldProps();
    updateResetFieldsBtn();
    S.selectedId = null;
    S.searchMatches = [];
    S.searchCursor = -1;
    S.current = 0;
    S.zoomFactor = 1;
    $("#edSearchInput").value = "";
    updateSearchUI();
    $("#edFileMeta").textContent = `Opening ${S.fileName}…`;
    // Hide the "No PDF open yet" card as soon as opening starts so it
    // doesn't linger over the loading state.
    $("#edEmpty").hidden = true;
    setStatus("ok", `Opening ${S.fileName}…`);
    try {
      if (restored?.docInfo) {
        S.docInfo = restored.docInfo;
      } else {
        const form = new FormData();
        form.append("file", blob, S.fileName);
        const res = await fetch("/api/editor/inspect", { method: "POST", body: form });
        if (!res.ok) throw new Error(await errorDetail(res));
        S.docInfo = await res.json();
      }
    } catch (err) {
      S.file = null;
      $("#edFileMeta").textContent = "No PDF open.";
      const emptyEl = $("#edEmpty");
      if (emptyEl) emptyEl.hidden = false;
      showError(err, `Could not open “${S.fileName}”`);
      return;
    }
    S.pages = S.docInfo.pages.map((_, i) => ({ orig: i, rotation: 0, include: true }));
    for (const f of S.docInfo.fields) {
      f.origName = f.origName || f.name;
      if (f.kind !== "button") S.fieldsValues[f.name] = f.value;
      S.fieldRects[f.name] = [...f.rect];
    }
    if (restored?.state) {
      const rs = restored.state;
      if (Array.isArray(rs.annotations)) S.annotations = rs.annotations;
      if (rs.fieldsValues) S.fieldsValues = { ...S.fieldsValues, ...rs.fieldsValues };
      if (rs.fieldRects) S.fieldRects = { ...S.fieldRects, ...rs.fieldRects };
      if (rs.fieldMoves) S.fieldMoves = rs.fieldMoves;
      if (rs.fieldStyles) S.fieldStyles = rs.fieldStyles;
      if (rs.fieldRenames) S.fieldRenames = rs.fieldRenames;
      if (Array.isArray(rs.fieldDeletes)) S.fieldDeletes = rs.fieldDeletes;
      if (Array.isArray(rs.newFields)) S.newFields = rs.newFields;
      if (Array.isArray(rs.pages) && rs.pages.length &&
          rs.pages.every((p) => Number.isInteger(p.orig) && p.orig >= 0 && p.orig < S.docInfo.page_count)) {
        S.pages = rs.pages;
      }
      S.current = clamp(rs.current || 0, 0, Math.max(0, S.pages.length - 1));
      S.selectedId = rs.selectedId || null;
    }
    updateResetFieldsBtn();
    const fieldCount = S.docInfo.fields.filter((f) => f.kind !== "button").length;
    $("#edFileMeta").textContent =
      `${S.fileName} · ${S.docInfo.page_count} page${S.docInfo.page_count === 1 ? "" : "s"} · ${fieldCount} form field${fieldCount === 1 ? "" : "s"}`;
    $("#edEmpty").hidden = true;
    $("#edCanvasWrap").hidden = false;
    const restoreBanner = $("#edRestoreBanner");
    if (restoreBanner) restoreBanner.hidden = true;
    setStatus("ok", fieldCount
      ? `Opened ${S.fileName}. Dashed boxes are this PDF's form fields — click one to fill it, or drag its ⠿ grip to move it. Pick a tool above to add text, drawings or redactions.`
      : `Opened ${S.fileName}. Pick a tool above to add text, drawings, stamps or redactions.`);
    renderThumbs();
    await renderCurrentPage();
    initHistory();
    scheduleAutosave();
  }

  async function openTemplate() {
    try {
      setStatus("", "");
      const res = await fetch("/api/editor/template");
      if (!res.ok) throw new Error(await errorDetail(res));
      const blob = await res.blob();
      await loadFile(blob, "Perfect_Editable_Form1_fixed.pdf");
    } catch (err) {
      showError(err, "Could not open the template PDF");
    }
  }

  function updateLastFilledBtn() {
    $("#edLastFilledBtn").disabled = !(window.__lastFilledPdfBlob || S.idbLastFilled?.blob);
  }

  /* The standalone editor page runs in its own tab, so the Form Filler tab
     hands its last generated PDF over through IndexedDB + BroadcastChannel
     (see app.js). */
  function idbLoadLastFilled() {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open("formfiller", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          try {
            const get = req.result.transaction("kv", "readonly").objectStore("kv").get("lastFilled");
            get.onsuccess = () => resolve(get.result || null);
            get.onerror = () => resolve(null);
          } catch (_) { resolve(null); }
        };
      } catch (_) { resolve(null); }
    });
  }

  /* ---------- continuous page rendering (all pages, lazy images) ---------- */
  let pageObserver = null;
  function slotEl(idx) {
    return pagesCol ? pagesCol.querySelector(`.ed-page-slot[data-idx="${idx}"]`) : null;
  }
  function wrapElAt(idx) {
    const s = slotEl(idx);
    return s ? s.querySelector(".ed-page-wrap") : null;
  }
  function computeScale(info) {
    const scroller = $("#edPageScroller");
    const availW = Math.max(280, scroller.clientWidth - 26);
    if (S.zoomMode === "fit-page") {
      const availH = Math.max(240, (scroller.clientHeight || window.innerHeight) - 44);
      return clamp(Math.min(availW / info.width, availH / info.height) * S.zoomFactor, 0.15, 5);
    }
    return clamp((availW / info.width) * S.zoomFactor, 0.15, 5);
  }
  function applyPageSizes() {
    const info = currentPageInfo();
    if (!info) return;
    S.scale = computeScale(info);
    S.pages.forEach((entry, idx) => {
      const pi = S.docInfo.pages[entry.orig];
      // Every slot (rendered or virtualized placeholder) carries its full
      // height so the scrollbar geometry stays exact for all pages.
      const slot = slotEl(idx);
      if (slot) slot.style.height = `${Math.round(20 + pi.height * S.scale)}px`;
      const wEl = wrapElAt(idx);
      if (!wEl) return;
      wEl.style.width = `${Math.round(pi.width * S.scale)}px`;
      wEl.style.height = `${Math.round(pi.height * S.scale)}px`;
      wEl.dataset.tool = S.tool;
    });
    updateNavLabels();
  }
  function loadPageImage(idx) {
    const entry = S.pages[idx];
    const slot = slotEl(idx);
    if (!entry || !slot || !slot.querySelector("img")) return;
    const bucket = clamp(Math.ceil(S.scale * 4) / 4, 0.5, 4);
    const key = `${bucket}:${$("#edShowFields").checked ? 1 : 0}`;
    if (slot.dataset.bucketKey === key) return;
    slot.dataset.bucketKey = key;
    renderRequest(entry.orig, bucket, $("#edShowFields").checked)
      .then((url) => {
        const img = slot.querySelector("img");
        if (img && slot.dataset.bucketKey === key) img.src = url;
      })
      .catch((err) => { slot.dataset.bucketKey = ""; showError(err, "Could not render a page"); });
  }
  function loadVisiblePages() {
    if (!pagesCol) return;
    for (const s of $$(".ed-page-slot", pagesCol)) {
      const r = s.getBoundingClientRect();
      if (r.bottom > -500 && r.top < window.innerHeight + 500) loadPageImage(Number(s.dataset.idx));
    }
  }
  function ensurePageObserver() {
    if (pageObserver || !("IntersectionObserver" in window)) return;
    pageObserver = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.isIntersecting) loadPageImage(Number(en.target.dataset.idx));
      }
    }, { rootMargin: "700px" });
  }
  /* Virtualized page list: every page has a cheap slot shell at its exact
     height, but only a window around the current page gets a live wrap
     (image + overlays). Slots render/unrender as you scroll. */
  function renderSlot(idx) {
    const slot = slotEl(idx);
    if (!slot || slot.querySelector(".ed-page-wrap")) return;
    const entry = S.pages[idx];
    const info = S.docInfo.pages[entry.orig];
    const wrapEl = document.createElement("div");
    wrapEl.className = "ed-page-wrap";
    wrapEl.dataset.orig = String(entry.orig);
    wrapEl.dataset.idx = String(idx);
    wrapEl.dataset.tool = S.tool;
    wrapEl.style.width = `${Math.round(info.width * S.scale)}px`;
    wrapEl.style.height = `${Math.round(info.height * S.scale)}px`;
    const img = document.createElement("img");
    img.alt = `PDF page ${entry.orig + 1}`;
    img.draggable = false;
    img.addEventListener("dragstart", (e) => e.preventDefault());
    const ov = document.createElement("div");
    ov.className = "ed-overlay";
    wrapEl.append(img, ov);
    slot.appendChild(wrapEl);
    wrapEl.addEventListener("pointerdown", onPagePointerDown);
    drawOverlaysFor(idx);
    loadPageImage(idx);
  }
  function unrenderSlot(idx) {
    const slot = slotEl(idx);
    const wEl = slot ? slot.querySelector(".ed-page-wrap") : null;
    if (wEl) wEl.remove();
    if (slot) slot.dataset.bucketKey = "";
  }
  function ensureWindow(idx) {
    const behind = 2, ahead = 3;
    const start = Math.max(0, idx - behind);
    const end = Math.min(S.pages.length - 1, idx + ahead);
    for (let i = start; i <= end; i++) renderSlot(i);
    for (let i = 0; i < S.pages.length; i++) {
      if (i < start - 1 || i > end + 1) unrenderSlot(i);
    }
  }
  function buildPageSlots() {
    if (!pagesCol || !S.docInfo) return;
    ensurePageObserver();
    pagesCol.innerHTML = "";
    S.pages.forEach((entry, idx) => {
      const slot = document.createElement("div");
      slot.className = "ed-page-slot";
      slot.dataset.idx = String(idx);
      const chip = document.createElement("div");
      chip.className = "ed-page-num";
      chip.textContent = `Page ${idx + 1} of ${S.pages.length}`;
      slot.appendChild(chip);
      pagesCol.appendChild(slot);
      if (pageObserver) pageObserver.observe(slot);
    });
    applyPageSizes();
    ensureWindow(S.current);
    loadVisiblePages();
  }
  /* Rebuilds all page slots (used after load / structural page changes). */
  async function renderCurrentPage() {
    if (!S.file || !S.docInfo) return;
    buildPageSlots();
    updateNavLabels();
  }
  /* View anchor for zooming: the slot under a point (default: viewport
     centre) plus fractional offsets, so zooming keeps that spot centred
     instead of jumping to the top-left. */
  function captureViewAnchor(point) {
    const scroller = $("#edPageScroller");
    if (!scroller || !S.file) return null;
    const scRect = scroller.getBoundingClientRect();
    const cy = point?.y ?? (scRect.top + scRect.height / 2);
    const cx = point?.x ?? (scRect.left + scRect.width / 2);
    for (const slot of $$(".ed-page-slot", pagesCol)) {
      const r = slot.getBoundingClientRect();
      if (cy >= r.top && cy <= r.bottom) {
        const wrap = slot.querySelector(".ed-page-wrap");
        const wr = wrap ? wrap.getBoundingClientRect() : r;
        return {
          idx: Number(slot.dataset.idx),
          yRatio: (cy - r.top) / Math.max(1, r.height),
          xRatio: clamp((cx - wr.left) / Math.max(1, wr.width), 0, 1),
        };
      }
    }
    return null;
  }
  function restoreViewAnchor(anchor) {
    if (!anchor) return;
    const scroller = $("#edPageScroller");
    const slot = slotEl(anchor.idx);
    if (!scroller || !slot) return;
    const scRect = scroller.getBoundingClientRect();
    const r = slot.getBoundingClientRect();
    scroller.scrollTop += (r.top + anchor.yRatio * r.height) - (scRect.top + scroller.clientHeight / 2);
    const wrap = slot.querySelector(".ed-page-wrap");
    if (wrap) {
      const wr = wrap.getBoundingClientRect();
      scroller.scrollLeft += (wr.left + anchor.xRatio * wr.width) - (scRect.left + scroller.clientWidth / 2);
    }
  }
  /* Re-applies sizes after a zoom/layout change without rebuilding DOM,
     preserving the anchored view point across the resize. */
  function applyZoom(point) {
    if (!S.file || !S.docInfo) return;
    const anchor = captureViewAnchor(point);
    applyPageSizes();
    for (const s of $$(".ed-page-slot", pagesCol)) s.dataset.bucketKey = "";
    drawOverlays();
    loadVisiblePages();
    updateNavLabels();
    restoreViewAnchor(anchor);
    requestAnimationFrame(() => restoreViewAnchor(anchor));
  }

  function posPx(el, rectPt) {
    el.style.left = `${rectPt[0] * S.scale}px`;
    el.style.top = `${rectPt[1] * S.scale}px`;
    el.style.width = `${Math.max(4, (rectPt[2] - rectPt[0]) * S.scale)}px`;
    el.style.height = `${Math.max(4, (rectPt[3] - rectPt[1]) * S.scale)}px`;
  }

  function filteredMatches() {
    const present = new Set(S.pages.map((p) => p.orig));
    return S.searchMatches.filter((m) => present.has(m.page));
  }

  function drawOverlaysFor(idx) {
    const wEl = wrapElAt(idx);
    if (!wEl) return;
    const overlayEl = wEl.querySelector(".ed-overlay");
    const entry = S.pages[idx];
    if (!entry) return;
    const orig = entry.orig;
    const info = S.docInfo.pages[orig];
    overlayEl.innerHTML = "";

    if ($("#edShowFields").checked) {
      for (const f of S.docInfo.fields) {
        if (f.page !== orig || f.kind === "button") continue;
        if ((S.fieldDeletes || []).includes(f.origName || f.name)) continue;
        overlayEl.appendChild(buildFieldEl(f));
      }
      for (const nf of S.newFields) {
        if (nf.page !== orig) continue;
        overlayEl.appendChild(buildFieldEl(nf, { isNew: true }));
      }
    }

    const matches = filteredMatches();
    matches.forEach((m, i) => {
      if (m.page !== orig) return;
      const d = document.createElement("div");
      d.className = "ed-search-match" + (i === S.searchCursor ? " is-active" : "");
      posPx(d, m.rect);
      overlayEl.appendChild(d);
    });

    for (const ann of S.annotations) {
      if (ann.page !== orig) continue;
      const el = buildAnnEl(ann, info);
      if (el) overlayEl.appendChild(el);
    }
  }

  /* Redraws overlays on every page slot (kept name for existing callers). */
  function drawOverlays() {
    syncTextareas();
    S.pages.forEach((_, idx) => drawOverlaysFor(idx));
    updateAnnCount();
  }

  function updateResetFieldsBtn() {
    const btn = $("#edResetFieldsBtn");
    if (btn) btn.disabled = !(Object.keys(S.fieldMoves).length || S.newFields.some((n) => n.moved));
  }

  /* Record an existing field's move+resize vs its original PDF rect. */
  function updateFieldMove(f) {
    const cur = S.fieldRects[f.name] || f.rect;
    const dx = round2(cur[0] - f.rect[0]), dy = round2(cur[1] - f.rect[1]);
    const dw = round2((cur[2] - cur[0]) - (f.rect[2] - f.rect[0]));
    const dh = round2((cur[3] - cur[1]) - (f.rect[3] - f.rect[1]));
    if (!dx && !dy && !dw && !dh) delete S.fieldMoves[f.name];
    else S.fieldMoves[f.name] = [dx, dy, dw, dh, f.page];
  }

  /* Drag a form field's grip (move) or corner handle (resize). Works for
     PDF-native fields (delta stored in fieldMoves) and user-added fields
     (rect stored on the field object itself). */
  function startFieldTransform(e, holder, mode, getRect, setRect, f) {
    e.stopPropagation();
    e.preventDefault();
    const wrapEl = holder.closest(".ed-page-wrap");
    const info = S.docInfo.pages[f.page];
    if (!info) return;
    const base = [...getRect()];
    const startPt = getPt(e, wrapEl);
    const minW = f.kind === "checkbox" ? 12 : 36;
    const minH = f.kind === "checkbox" ? 12 : 14;
    let moved = false;
    function onMove(ev) {
      if (S.pinching) return;
      const pt = getPt(ev, wrapEl);
      const dx = pt.x - startPt.x, dy = pt.y - startPt.y;
      let rect;
      if (mode === "resize") {
        const x1 = Math.min(clamp(base[2] + dx, base[0] + minW, info.width), info.width);
        const y1 = Math.min(clamp(base[3] + dy, base[1] + minH, info.height), info.height);
        rect = [base[0], base[1], Math.max(x1, base[0] + 8), Math.max(y1, base[1] + 8)];
      } else {
        const w = base[2] - base[0], h = base[3] - base[1];
        const x0 = clamp(base[0] + dx, 0, Math.max(0, info.width - w));
        const y0 = clamp(base[1] + dy, 0, Math.max(0, info.height - h));
        rect = applySnap(wrapEl, [x0, y0, x0 + w, y0 + h], info);
      }
      rect = rect.map(round2);
      setRect(rect);
      posPx(holder, rect);
      moved = true;
    }
    function onUp(ev) {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      hideSnapGuides(wrapEl);
      // A click that only wobbled a few points on the grip/handle is not a
      // move: snap back so the field doesn't get stuck marked as moved.
      if (moved && ev) {
        const pt = getPt(ev, wrapEl);
        if (Math.hypot(pt.x - startPt.x, pt.y - startPt.y) < 3) {
          setRect(base);
          posPx(holder, base);
          moved = false;
        }
      }
      if (moved) {
        setStatus("ok", mode === "move"
          ? `Moved field "${f.name}" — the new position is applied when you Download edited PDF.`
          : `Resized field "${f.name}" — the new size is applied when you Download edited PDF.`);
        commitHistory();
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function removeNewField(id) {
    S.newFields = S.newFields.filter((n) => n.id !== id);
    if (S.activeField?.isNew && S.activeField.f.id === id) {
      S.activeField = null;
      hideFieldProps();
    }
    updateResetFieldsBtn();
    drawOverlays();
    commitHistory();
  }

  /* Rename a PDF-native field everywhere it is referenced client-side.
     The rename itself is sent as field_renames {originalName: newName}
     and applied server-side before fills/moves/styles. */
  function renameExistingField(f, rawName) {
    const clean = String(rawName || "").trim().replace(/[^A-Za-z0-9_.\-]/g, "_");
    const orig = f.origName || f.name;
    if (!clean || clean === f.name) return false;
    const deleted = new Set(S.fieldDeletes || []);
    const taken = new Set([
      ...(S.docInfo?.fields || [])
        .filter((x) => (x.origName || x.name) !== orig && !deleted.has(x.origName || x.name))
        .map((x) => x.name),
      ...S.newFields.map((n) => n.name),
    ]);
    if (taken.has(clean)) {
      setStatus("warn", `A field named "${clean}" already exists — rename not applied.`);
      return false;
    }
    const old = f.name;
    const moveKey = (obj) => {
      if (obj && old in obj) { obj[clean] = obj[old]; delete obj[old]; }
    };
    moveKey(S.fieldsValues);
    moveKey(S.fieldRects);
    moveKey(S.fieldMoves);
    moveKey(S.fieldStyles);
    for (const x of S.docInfo?.fields || []) {
      if (x.name === old) x.name = clean;
    }
    if (clean === orig) delete S.fieldRenames[orig];
    else S.fieldRenames[orig] = clean;
    return true;
  }

  /* Mark a PDF-native field for deletion (applied on download; undoable). */
  function deleteExistingField(f) {
    const orig = f.origName || f.name;
    if (!confirm(`Delete field "${f.name}" from the PDF?\nIts box and value will be removed in the downloaded file.`)) return;
    if (!S.fieldDeletes.includes(orig)) S.fieldDeletes.push(orig);
    if (S.activeField && !S.activeField.isNew && (S.activeField.f.origName || S.activeField.f.name) === orig) {
      S.activeField = null;
      hideFieldProps();
    }
    const idx = displayIdxForOrig(f.page);
    if (idx >= 0) drawOverlaysFor(idx);
    updateResetFieldsBtn();
    commitHistory();
    setStatus("ok", `Field "${f.name}" marked for deletion — applied on Download edited PDF (Ctrl+Z undoes).`);
  }

  function deleteActiveField() {
    const act = S.activeField;
    if (!act) return;
    if (act.isNew) removeNewField(act.f.id);
    else deleteExistingField(act.f);
  }

  /* Shared rect setters (used by buildFieldEl closures and the props panel). */
  function applyExistingFieldRect(f, holder, r) {
    S.fieldRects[f.name] = r;
    updateFieldMove(f);
    if (holder) holder.classList.toggle("is-moved", !!S.fieldMoves[f.name]);
    updateResetFieldsBtn();
  }
  function applyNewFieldRect(nf, holder, r) {
    nf.rect = r;
    nf.moved = r.some((v, i) => Math.abs(v - nf.origRect[i]) > 0.01);
    if (holder) holder.classList.toggle("is-moved", nf.moved);
    updateResetFieldsBtn();
  }
  function renameNewField(nf, rawName) {
    const clean = String(rawName || "").trim().replace(/[^A-Za-z0-9_.\-]/g, "_");
    if (!clean || clean === nf.name) return false;
    const taken = new Set([
      ...(S.docInfo?.fields || []).map((x) => x.name),
      ...S.newFields.filter((n) => n.id !== nf.id).map((n) => n.name),
    ]);
    if (taken.has(clean)) {
      setStatus("warn", `A field named "${clean}" already exists — rename not applied.`);
      return false;
    }
    nf.name = clean;
    return true;
  }

  function buildFieldEl(f, opts = {}) {
    const isNew = !!opts.isNew;
    const holder = document.createElement("div");
    const isMoved = isNew ? !!f.moved : !!S.fieldMoves[f.name];
    holder.className = "ed-field" + (isNew ? " is-new" : "") + (isMoved ? " is-moved" : "");
    holder.title = isNew
      ? `${f.name} (${f.type}) — new field: drag ⠿ to move, corner to resize, ✕ to delete`
      : `${f.name} (${f.type}) — drag ⠿ to move, corner handle to resize`;
    holder.dataset.fieldKey = isNew ? f.id : f.name;
    const getRect = () => isNew ? f.rect : (S.fieldRects[f.name] || f.rect);
    const setRect = (r) => {
      if (isNew) applyNewFieldRect(f, holder, r);
      else applyExistingFieldRect(f, holder, r);
    };
    const getVal = () => isNew ? f.value : S.fieldsValues[f.name];
    const setVal = (v) => {
      if (isNew) f.value = v; else S.fieldsValues[f.name] = v;
      scheduleValueCommit();
    };
    posPx(holder, getRect());
    let input;
    let isRadioBox = false;
    if (isNew && f.kind === "radio") {
      isRadioBox = true;
      input = document.createElement("div");
      input.className = "ed-radio-box";
      const rowHpx = ((getRect()[3] - getRect()[1]) * S.scale) / Math.max(1, (f.options || []).length);
      input.style.fontSize = `${clamp(rowHpx * 0.55, 9, 16)}px`;
      for (const opt of f.options || []) {
        const row = document.createElement("label");
        row.className = "ed-radio-row";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = `ed-new-${f.id}`;
        radio.value = opt;
        radio.checked = String(getVal() ?? "") === opt;
        radio.addEventListener("change", () => { if (radio.checked) setVal(opt); });
        const span = document.createElement("span");
        span.textContent = opt;
        row.append(radio, span);
        input.appendChild(row);
      }
    } else if (f.kind === "checkbox") {
      input = document.createElement("input");
      input.type = "checkbox";
      input.className = "ed-field-input";
      input.checked = Boolean(getVal());
      input.addEventListener("change", () => setVal(input.checked));
    } else if (f.kind === "choice" || f.kind === "radio") {
      input = document.createElement("select");
      input.className = "ed-field-input";
      const blank = document.createElement("option");
      blank.value = ""; blank.textContent = "—";
      input.appendChild(blank);
      for (const opt of f.options || []) {
        const o = document.createElement("option");
        o.value = opt; o.textContent = opt;
        input.appendChild(o);
      }
      input.value = String(getVal() ?? "");
      input.addEventListener("change", () => setVal(input.value));
    } else if (f.multiline) {
      input = document.createElement("textarea");
      input.className = "ed-field-input";
      input.value = String(getVal() ?? "");
      input.addEventListener("input", () => setVal(input.value));
    } else {
      input = document.createElement("input");
      input.type = "text";
      input.className = "ed-field-input";
      input.value = String(getVal() ?? "");
      input.addEventListener("input", () => setVal(input.value));
    }
    if (!isRadioBox) {
      const curRect = getRect();
      const hPx = (curRect[3] - curRect[1]) * S.scale;
      const styleFs = isNew ? f.font_size : (S.fieldStyles[f.name]?.font_size ?? f.font_size);
      input.style.fontSize = styleFs > 0
        ? `${styleFs * S.scale}px`
        : `${clamp(Math.min(15 * S.scale, hPx * 0.62), 9, 20)}px`;
      const textCol = isNew ? f.text_color : (S.fieldStyles[f.name]?.text_color ?? f.text_color);
      if (textCol) input.style.color = textCol;
      const borderCol = isNew ? f.border_color : (S.fieldStyles[f.name]?.border_color ?? f.border_color);
      if (borderCol) input.style.borderColor = borderCol;
    }
    const activate = () => {
      S.activeField = { f, isNew, holder, getRect, setRect };
      showFieldProps();
    };
    input.addEventListener("focus", activate);
    input.addEventListener("pointerdown", activate);
    const grip = document.createElement("span");
    grip.className = "ed-field-grip";
    grip.textContent = "⠿";
    grip.title = `Drag to move field ${f.name}`;
    const onGripDown = (mode) => (ev) => {
      if (S.tool === "erase") {
        ev.stopPropagation();
        if (isNew) removeNewField(f.id); else deleteExistingField(f);
        return;
      }
      activate();
      startFieldTransform(ev, holder, mode, getRect, setRect, f);
    };
    grip.addEventListener("pointerdown", onGripDown("move"));
    const resize = document.createElement("span");
    resize.className = "ed-field-resize";
    resize.title = `Drag to resize field ${f.name}`;
    resize.addEventListener("pointerdown", onGripDown("resize"));
    holder.appendChild(input);
    holder.appendChild(grip);
    holder.appendChild(resize);
    {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "ed-field-del";
      del.textContent = "✕";
      del.title = isNew ? `Delete new field ${f.name}` : `Delete field ${f.name} from the PDF`;
      del.addEventListener("pointerdown", (e) => e.stopPropagation());
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isNew) removeNewField(f.id); else deleteExistingField(f);
      });
      holder.appendChild(del);
    }
    if (isNew) {
      grip.addEventListener("dblclick", () => {
        const entered = prompt(`New name for this field (was "${f.name}")`, f.name);
        if (entered == null) return;
        if (renameNewField(f, entered)) {
          const idx = displayIdxForOrig(f.page);
          if (idx >= 0) drawOverlaysFor(idx);
          showFieldProps();
          commitHistory();
          setStatus("ok", `Field renamed to "${f.name}".`);
        }
      });
    } else {
      grip.addEventListener("dblclick", () => {
        const entered = prompt(`New name for this field (was "${f.name}")`, f.name);
        if (entered == null) return;
        if (renameExistingField(f, entered)) {
          const idx = displayIdxForOrig(f.page);
          if (idx >= 0) drawOverlaysFor(idx);
          showFieldProps();
          commitHistory();
          setStatus("ok", `Field renamed to "${f.name}" — applies on Download edited PDF.`);
        }
      });
    }
    holder.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (S.tool === "erase") {
        if (isNew) removeNewField(f.id); else deleteExistingField(f);
      }
    });
    return holder;
  }

  function findAnn(id) { return S.annotations.find((a) => a.id === id) || null; }

  function attachDeleteBtn(el, ann) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-ann-del";
    b.textContent = "✕";
    b.title = "Delete this item";
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => { e.stopPropagation(); deleteAnn(ann.id); });
    el.appendChild(b);
  }

  function buildAnnEl(ann, info) {
    const selected = ann.id === S.selectedId;
    let el;
    if (ann.type === "draw" || ann.type === "line") {
      el = document.createElementNS(SVGNS, "svg");
      el.setAttribute("class", "ed-ann ed-svg");
      el.style.left = "0px"; el.style.top = "0px";
      el.style.width = `${Math.round(info.width * S.scale)}px`;
      el.style.height = `${Math.round(info.height * S.scale)}px`;
      const pl = document.createElementNS(SVGNS, "polyline");
      pl.setAttribute("points", ann.points.map((p) => `${p[0] * S.scale},${p[1] * S.scale}`).join(" "));
      pl.setAttribute("fill", "none");
      pl.setAttribute("stroke", ann.color || "#2f4bd7");
      pl.setAttribute("stroke-width", String(Math.max(1, (ann.width || 2) * S.scale)));
      pl.setAttribute("stroke-linecap", "round");
      pl.setAttribute("stroke-linejoin", "round");
      el.appendChild(pl);
    } else if (ann.type === "text") {
      el = document.createElement("div");
      el.className = "ed-ann ed-textbox";
      posPx(el, ann.rect);
      el.style.color = ann.color || "#16213a";
      el.style.fontSize = `${(ann.font_size || 14) * S.scale}px`;
      const grip = document.createElement("span");
      grip.className = "ed-drag-handle";
      grip.textContent = "⠿";
      grip.title = "Drag to move this text box";
      const ta = document.createElement("textarea");
      ta.className = "ed-text-input";
      ta.dataset.annId = ann.id;
      ta.value = ann.text || "";
      ta.placeholder = "Type here…";
      ta.addEventListener("input", () => { ann.text = ta.value; scheduleValueCommit(); });
      const resize = document.createElement("span");
      resize.className = "ed-resize-handle";
      resize.title = "Drag to resize";
      el.append(grip, ta, resize);
    } else if (ann.type === "stamp") {
      el = document.createElement("div");
      el.className = "ed-ann ed-stamp";
      posPx(el, ann.rect);
      el.style.color = ann.color || "#177245";
      el.style.border = `${Math.max(2, 2.5 * S.scale)}px solid ${ann.color || "#177245"}`;
      el.style.fontSize = `${(ann.font_size || 20) * S.scale}px`;
      el.style.transform = "rotate(-18deg)";
      el.textContent = ann.text || "";
    } else if (ann.type === "redact") {
      el = document.createElement("div");
      el.className = "ed-ann ed-redact";
      posPx(el, ann.rect);
      el.style.fontSize = `${clamp(11 * S.scale, 8, 16)}px`;
      el.textContent = "REDACTED";
    } else if (ann.type === "highlight") {
      el = document.createElement("div");
      el.className = "ed-ann ed-highlight";
      posPx(el, ann.rect);
      el.style.background = ann.color || "#ffe45c";
    } else if (ann.type === "rect" || ann.type === "ellipse") {
      el = document.createElement("div");
      el.className = "ed-ann";
      posPx(el, ann.rect);
      el.style.border = `${Math.max(1, (ann.width || 2) * S.scale)}px solid ${ann.color || "#d92d20"}`;
      if (ann.type === "ellipse") el.style.borderRadius = "50%";
      if (ann.fill) el.style.background = ann.fill;
    } else {
      return null;
    }
    el.dataset.annId = ann.id;
    el.classList.toggle("is-selected", selected);
    attachDeleteBtn(el, ann);
    return el;
  }

  function syncTextareas() {
    for (const ta of $$(".ed-text-input")) {
      const ann = findAnn(ta.dataset.annId);
      if (ann) ann.text = ta.value;
    }
  }

  function selectAnn(id) {
    S.selectedId = id;
    for (const el of $$(".ed-ann")) {
      el.classList.toggle("is-selected", el.dataset.annId === id);
    }
    updateAnnCount();
  }

  function deleteAnn(id) {
    S.annotations = S.annotations.filter((a) => a.id !== id);
    if (S.selectedId === id) S.selectedId = null;
    drawOverlays();
    updateAnnCount();
    commitHistory();
  }

  /* Snap a rect to page edges/centre within 6pt, showing guide lines. */
  function applySnap(wrapEl, rect, info) {
    const w = rect[2] - rect[0], h = rect[3] - rect[1];
    let guideX = null, guideY = null;
    for (const c of [0, (info.width - w) / 2, info.width - w]) {
      if (Math.abs(rect[0] - c) <= 6) { rect[0] = c; rect[2] = c + w; guideX = c + w / 2; break; }
    }
    for (const c of [0, (info.height - h) / 2, info.height - h]) {
      if (Math.abs(rect[1] - c) <= 6) { rect[1] = c; rect[3] = c + h; guideY = c + h / 2; break; }
    }
    if (wrapEl) {
      let gv = wrapEl.querySelector(".ed-snap-guide-v");
      let gh = wrapEl.querySelector(".ed-snap-guide-h");
      if (!gv) {
        gv = document.createElement("div"); gv.className = "ed-snap-guide-v"; wrapEl.appendChild(gv);
        gh = document.createElement("div"); gh.className = "ed-snap-guide-h"; wrapEl.appendChild(gh);
      }
      if (guideX != null) { gv.style.display = "block"; gv.style.left = `${guideX * S.scale}px`; } else gv.style.display = "none";
      if (guideY != null) { gh.style.display = "block"; gh.style.top = `${guideY * S.scale}px`; } else gh.style.display = "none";
    }
    return rect;
  }
  function hideSnapGuides(wrapEl) {
    if (!wrapEl) return;
    for (const sel of [".ed-snap-guide-v", ".ed-snap-guide-h"]) {
      const g = wrapEl.querySelector(sel);
      if (g) g.style.display = "none";
    }
  }

  /* ---------- moving / resizing existing items ---------- */
  function startMove(e, ann, el, mode, wrapEl) {
    e.preventDefault();
    const info = S.docInfo.pages[ann.page];
    const startPt = getPt(e, wrapEl);
    const rect0 = ann.rect ? [...ann.rect] : null;
    const points0 = ann.points ? ann.points.map((p) => [...p]) : null;
    const before = JSON.stringify({ r: ann.rect, p: ann.points });
    const svgPl = el.querySelector("polyline");
    function onMove(ev) {
      if (S.pinching) return;
      const pt = getPt(ev, wrapEl);
      const dx = pt.x - startPt.x;
      const dy = pt.y - startPt.y;
      if (rect0) {
        if (mode === "resize") {
          ann.rect = [
            rect0[0], rect0[1],
            clamp(rect0[2] + dx, rect0[0] + 36, info.width),
            clamp(rect0[3] + dy, rect0[1] + 18, info.height),
          ];
        } else {
          const w = rect0[2] - rect0[0], h = rect0[3] - rect0[1];
          let x0 = clamp(rect0[0] + dx, 0, info.width - w);
          let y0 = clamp(rect0[1] + dy, 0, info.height - h);
          ann.rect = applySnap(wrapEl, [x0, y0, x0 + w, y0 + h], info);
        }
        posPx(el, ann.rect);
      } else if (points0) {
        ann.points = points0.map(([x, y]) => [clamp(x + dx, 0, info.width), clamp(y + dy, 0, info.height)]);
        if (svgPl) {
          svgPl.setAttribute("points", ann.points.map((p) => `${p[0] * S.scale},${p[1] * S.scale}`).join(" "));
        }
      }
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      hideSnapGuides(wrapEl);
      if (JSON.stringify({ r: ann.rect, p: ann.points }) !== before) commitHistory();
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /* ---------- page pointer handling: tools ---------- */
  function setTool(name) {
    S.tool = name;
    for (const wEl of $$(".ed-page-wrap")) wEl.dataset.tool = name;
    for (const b of $$(".ed-tool")) {
      const on = b.dataset.tool === name;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }

  function addAnn(ann) {
    ann.id = nextAnnId();
    S.annotations.push(ann);
    S.selectedId = ann.id;
    drawOverlays();
    updateAnnCount();
    commitHistory();
    return ann;
  }

  function beginCreateDrag(e, startPt, entry, wrapEl) {
    const tool = S.tool;
    const st = settings();
    const info = S.docInfo.pages[entry.orig];
    const overlayEl = wrapEl.querySelector(".ed-overlay");
    let tempEl = null;
    let points = [];
    if (tool === "draw" || tool === "line") {
      tempEl = document.createElementNS(SVGNS, "svg");
      tempEl.setAttribute("class", "ed-ann ed-svg ed-temp");
      tempEl.style.left = "0px"; tempEl.style.top = "0px";
      tempEl.style.width = `${Math.round(info.width * S.scale)}px`;
      tempEl.style.height = `${Math.round(info.height * S.scale)}px`;
      const pl = document.createElementNS(SVGNS, "polyline");
      pl.setAttribute("fill", "none");
      pl.setAttribute("stroke", st.color);
      pl.setAttribute("stroke-width", String(Math.max(1, st.width * S.scale)));
      pl.setAttribute("stroke-linecap", "round");
      pl.setAttribute("stroke-linejoin", "round");
      tempEl.appendChild(pl);
      points = [[startPt.x, startPt.y]];
      pl.setAttribute("points", `${startPt.x * S.scale},${startPt.y * S.scale}`);
      overlayEl.appendChild(tempEl);
    } else {
      tempEl = document.createElement("div");
      tempEl.className = "ed-ann ed-temp";
      if (tool === "highlight") { tempEl.classList.add("ed-highlight"); tempEl.style.background = st.color; }
      else if (tool === "redact") { tempEl.classList.add("ed-redact"); tempEl.textContent = "REDACTED"; }
      else if (tool === "rect") { tempEl.style.border = `${Math.max(1, st.width * S.scale)}px solid ${st.color}`; }
      else if (tool === "ellipse") { tempEl.style.border = `${Math.max(1, st.width * S.scale)}px solid ${st.color}`; tempEl.style.borderRadius = "50%"; }
      posPx(tempEl, [startPt.x, startPt.y, startPt.x + 1, startPt.y + 1]);
      overlayEl.appendChild(tempEl);
    }
    const plEl = tempEl.querySelector("polyline");
    function onMove(ev) {
      if (S.pinching) return;
      const pt = getPt(ev, wrapEl);
      if (tool === "draw") {
        const last = points[points.length - 1];
        if (Math.hypot(pt.x - last[0], pt.y - last[1]) < 1.2) return;
        points.push([round2(pt.x), round2(pt.y)]);
        if (plEl) plEl.setAttribute("points", points.map((p) => `${p[0] * S.scale},${p[1] * S.scale}`).join(" "));
      } else if (tool === "line") {
        points = [[startPt.x, startPt.y], [pt.x, pt.y]];
        if (plEl) plEl.setAttribute("points", points.map((p) => `${p[0] * S.scale},${p[1] * S.scale}`).join(" "));
      } else {
        posPx(tempEl, [Math.min(startPt.x, pt.x), Math.min(startPt.y, pt.y), Math.max(startPt.x, pt.x), Math.max(startPt.y, pt.y)]);
      }
    }
    function onUp(ev) {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      tempEl.remove();
      if (!entry) return;
      const pt = getPt(ev, wrapEl);
      if (tool === "draw") {
        if (points.length >= 2) {
          addAnn({ type: "draw", page: entry.orig, points: points.map((p) => [round2(p[0]), round2(p[1])]), color: st.color, width: st.width });
        }
      } else if (tool === "line") {
        if (Math.hypot(pt.x - startPt.x, pt.y - startPt.y) >= 3) {
          addAnn({ type: "line", page: entry.orig, points: [[round2(startPt.x), round2(startPt.y)], [round2(pt.x), round2(pt.y)]], color: st.color, width: st.width });
        }
      } else {
        const rect = [Math.min(startPt.x, pt.x), Math.min(startPt.y, pt.y), Math.max(startPt.x, pt.x), Math.max(startPt.y, pt.y)];
        if (rect[2] - rect[0] >= 4 && rect[3] - rect[1] >= 4) {
          const cleanRect = rect.map(round2);
          if (tool === "highlight") addAnn({ type: "highlight", page: entry.orig, rect: cleanRect, color: st.color });
          else if (tool === "redact") addAnn({ type: "redact", page: entry.orig, rect: cleanRect });
          else addAnn({ type: tool, page: entry.orig, rect: cleanRect, color: st.color, width: st.width });
        }
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function onPagePointerDown(e) {
    if (!S.file || !S.docInfo) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (S.pinching) return;
    const wrapEl = e.currentTarget;
    const idx = Number(wrapEl.dataset.idx);
    if (idx !== S.current) {
      S.current = idx;
      markCurrentThumb();
      updateNavLabels();
    }
    syncTextareas();
    const annEl = e.target.closest ? e.target.closest(".ed-ann") : null;
    if (e.target.closest && e.target.closest(".ed-field")) return; // native field interaction
    // Clicking the page outside a field deselects it: drop field focus
    // explicitly (the create-tool paths preventDefault the native blur).
    if (document.activeElement && document.activeElement.closest
        && document.activeElement.closest(".ed-field")) {
      document.activeElement.blur();
    }
    const pt = getPt(e, wrapEl);
    const entry = S.pages[idx];
    if (!entry) return;

    if (S.tool === "erase" && annEl) {
      deleteAnn(annEl.dataset.annId);
      return;
    }
    if (annEl) {
      const ann = findAnn(annEl.dataset.annId);
      if (!ann) return;
      selectAnn(ann.id);
      S.activeField = null;
      hideFieldProps();
      if (S.tool !== "select") return;
      if (e.target.closest(".ed-drag-handle")) startMove(e, ann, annEl, "move", wrapEl);
      else if (e.target.closest(".ed-resize-handle")) startMove(e, ann, annEl, "resize", wrapEl);
      else if (ann.type === "text" && e.target.classList.contains("ed-text-input")) { /* typing */ }
      else if (ann.type !== "text") startMove(e, ann, annEl, "move", wrapEl);
      return;
    }

    // page background
    if (S.tool === "select") {
      selectAnn(null);
      S.activeField = null;
      hideFieldProps();
      drawOverlays();
      return;
    }
    e.preventDefault();
    const info = S.docInfo.pages[entry.orig];
    const st = settings();
    if (S.tool === "text") {
      const w = 200, h = 56;
      const x = clamp(pt.x, 0, Math.max(0, info.width - 90));
      const y = clamp(pt.y, 0, Math.max(0, info.height - 30));
      const ann = addAnn({
        type: "text", page: entry.orig,
        rect: [round2(x), round2(y), round2(Math.min(info.width, x + w)), round2(Math.min(info.height, y + h))],
        text: "", font_size: st.fontSize, color: st.color,
      });
      setTool("select");
      const ta = wrapEl.querySelector(`.ed-text-input[data-ann-id="${ann.id}"]`);
      if (ta) { ta.focus(); }
      return;
    }
    if (S.tool === "stamp") {
      const text = ($("#edStampText").value || "STAMP").trim() || "STAMP";
      const w = 200, h = 48;
      const x = clamp(pt.x - w / 2, 0, Math.max(0, info.width - w));
      const y = clamp(pt.y - h / 2, 0, Math.max(0, info.height - h));
      addAnn({
        type: "stamp", page: entry.orig,
        rect: [round2(x), round2(y), round2(x + w), round2(y + h)],
        text, font_size: Math.max(16, st.fontSize), color: st.color,
      });
      setTool("select");
      return;
    }
    if (["draw", "highlight", "rect", "line", "ellipse", "redact"].includes(S.tool)) {
      beginCreateDrag(e, pt, entry, wrapEl);
    }
  }

  /* ---------- keyboard shortcuts, nudging, zoom helpers ---------- */
  function zoomBy(delta, point) {
    S.zoomFactor = clamp(S.zoomFactor + delta, 0.4, 3);
    applyZoom(point);
  }
  function setZoomMode(mode, point) {
    S.zoomMode = mode;
    S.zoomFactor = 1;
    applyZoom(point);
  }
  function nudgeSelection(dx, dy) {
    if (S.selectedId) {
      const ann = findAnn(S.selectedId);
      if (!ann) return false;
      const info = S.docInfo.pages[ann.page];
      if (ann.rect) {
        const w = ann.rect[2] - ann.rect[0], h = ann.rect[3] - ann.rect[1];
        const x0 = clamp(ann.rect[0] + dx, 0, Math.max(0, info.width - w));
        const y0 = clamp(ann.rect[1] + dy, 0, Math.max(0, info.height - h));
        ann.rect = [round2(x0), round2(y0), round2(x0 + w), round2(y0 + h)];
      } else if (ann.points) {
        ann.points = ann.points.map(([x, y]) => [round2(clamp(x + dx, 0, info.width)), round2(clamp(y + dy, 0, info.height))]);
      } else {
        return false;
      }
      drawOverlays();
      commitHistory();
      return true;
    }
    if (S.activeField) {
      const { f, getRect, setRect } = S.activeField;
      const info = S.docInfo.pages[f.page];
      const r = getRect();
      const w = r[2] - r[0], h = r[3] - r[1];
      const x0 = clamp(r[0] + dx, 0, Math.max(0, info.width - w));
      const y0 = clamp(r[1] + dy, 0, Math.max(0, info.height - h));
      setRect([round2(x0), round2(y0), round2(x0 + w), round2(y0 + h)]);
      const idx = displayIdxForOrig(f.page);
      if (idx >= 0) drawOverlaysFor(idx);
      commitHistory();
      return true;
    }
    return false;
  }

  document.addEventListener("keydown", (e) => {
    if (view.hidden) return;
    if (e.key === "Escape" && !$("#edPrintPreviewModal")?.hidden) {
      closePrintPreview();
      return;
    }
    const t = e.target;
    const editable = !!(t.closest && t.closest("input, textarea, select, [contenteditable]"));
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      syncTextareas();
      if (e.shiftKey) redoHistory(); else undoHistory();
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      syncTextareas();
      redoHistory();
      return;
    }
    if (editable) {
      if (e.key === "Escape") t.blur();
      return;
    }
    if (mod || e.altKey) return;
    if (e.key === "Escape") {
      selectAnn(null);
      S.activeField = null;
      hideFieldProps();
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (S.selectedId) { e.preventDefault(); deleteAnn(S.selectedId); }
      else if (S.activeField) { e.preventDefault(); deleteActiveField(); }
      return;
    }
    if (e.key.startsWith("Arrow")) {
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      if (nudgeSelection(dx, dy)) { e.preventDefault(); return; }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        gotoPage(S.current + (dx > 0 ? 1 : -1));
      }
      return;
    }
    if (e.key === "+" || e.key === "=") { zoomBy(0.15); return; }
    if (e.key === "-") { zoomBy(-0.15); return; }
    if (e.key === "0") { setZoomMode("fit-width"); return; }
    if (e.key === "9") { setZoomMode("fit-page"); return; }
    if (e.key.length === 1) {
      const toolKeys = { v: "select", t: "text", d: "draw", h: "highlight", r: "rect", l: "line", s: "stamp", e: "erase" };
      const tk = toolKeys[e.key.toLowerCase()];
      if (tk) setTool(tk);
    }
  });

  // Track the current page from scrolling (continuous view).
  let scrollRaf = false;
  $("#edPageScroller")?.addEventListener("scroll", () => {
    if (scrollRaf) return;
    scrollRaf = true;
    requestAnimationFrame(() => {
      scrollRaf = false;
      const sc = $("#edPageScroller");
      if (!sc || !S.file) return;
      const mid = sc.getBoundingClientRect().top + sc.clientHeight / 2;
      let best = S.current, bestD = Infinity;
      for (const slot of $$(".ed-page-slot", pagesCol)) {
        const r = slot.getBoundingClientRect();
        const d = Math.abs((r.top + r.bottom) / 2 - mid);
        if (d < bestD) { bestD = d; best = Number(slot.dataset.idx); }
      }
      if (best !== S.current) {
        S.current = best;
        ensureWindow(best);
        markCurrentThumb();
        updateNavLabels();
      }
    });
  }, { passive: true });

  /* ---------- touch pinch zoom + Ctrl-wheel zoom ----------
     Two-finger gestures on the page column scale the zoom factor (the
     scroller uses touch-action: pan-y so vertical scrolling stays native
     while pinch is delivered as pointer events). Ongoing drags pause
     while pinching (S.pinching guards in the move handlers). */
  const pinchPointers = new Map();
  let pinchState = null;
  let pinchRaf = false;
  function pinchDistance() {
    const pts = [...pinchPointers.values()];
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }
  pagesCol?.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    pinchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinchPointers.size === 2) {
      pinchState = { startDist: pinchDistance(), startFactor: S.zoomFactor };
      S.pinching = true;
    }
  });
  pagesCol?.addEventListener("pointermove", (e) => {
    if (!pinchPointers.has(e.pointerId)) return;
    pinchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinchPointers.size === 2 && pinchState && pinchState.startDist > 0) {
      S.zoomFactor = clamp(pinchState.startFactor * (pinchDistance() / pinchState.startDist), 0.4, 3);
      if (!pinchRaf) {
        const pts = [...pinchPointers.values()];
        const anchor = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        pinchRaf = true;
        requestAnimationFrame(() => { pinchRaf = false; applyZoom(anchor); });
      }
    }
  }, { passive: true });
  const endPinch = (e) => {
    pinchPointers.delete(e.pointerId);
    if (pinchPointers.size < 2) { pinchState = null; S.pinching = false; }
  };
  pagesCol?.addEventListener("pointerup", endPinch);
  pagesCol?.addEventListener("pointercancel", endPinch);
  $("#edPageScroller")?.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 0.08 : -0.08, { x: e.clientX, y: e.clientY });
  }, { passive: false });

  /* ---------- field properties panel ---------- */
  function hideFieldProps() {
    const body = $("#edPropBody");
    if (body) body.hidden = true;
    const empty = $("#edPropEmpty");
    if (empty) empty.hidden = false;
  }
  function showFieldProps() {
    const act = S.activeField;
    const body = $("#edPropBody");
    const empty = $("#edPropEmpty");
    if (!act || !body) return;
    const f = act.f, isNew = act.isNew;
    if (empty) empty.hidden = true;
    body.hidden = false;
    const nameInp = $("#edPropName");
    if (nameInp) {
      nameInp.value = f.name;
      nameInp.readOnly = false;
      nameInp.title = "Rename this field (applies on Download edited PDF)";
    }
    const typeEl = $("#edPropType");
    if (typeEl) typeEl.textContent = `${f.type || f.kind} · page ${f.page + 1}${isNew ? " · added by you" : " · from the PDF"}`;
    const st = isNew
      ? { font_size: f.font_size || 0, text_color: f.text_color || "#000000", border_color: f.border_color || "#000000", use_border: !!f.border_color }
      : {
          ...(S.fieldStyles[f.name] || {}),
          font_size: S.fieldStyles[f.name]?.font_size ?? f.font_size ?? 0,
          text_color: S.fieldStyles[f.name]?.text_color ?? f.text_color ?? "#000000",
          border_color: S.fieldStyles[f.name]?.border_color ?? f.border_color ?? "#000000",
          use_border: !!(S.fieldStyles[f.name]?.border_color ?? f.border_color),
        };
    const fs = $("#edPropFontSize"); if (fs) fs.value = st.font_size || 0;
    const tc = $("#edPropTextColor"); if (tc) tc.value = st.text_color || "#000000";
    const bc = $("#edPropBorderColor"); if (bc) bc.value = st.border_color || "#000000";
    const ub = $("#edPropUseBorder"); if (ub) ub.checked = st.use_border;
    const del = $("#edPropDeleteBtn"); if (del) del.hidden = false;
  }
  function applyFieldStyle(partial) {
    const act = S.activeField;
    if (!act) return;
    const { f, isNew } = act;
    if (isNew) Object.assign(f, partial);
    else S.fieldStyles[f.name] = { ...(S.fieldStyles[f.name] || {}), ...partial };
    const idx = displayIdxForOrig(f.page);
    if (idx >= 0) drawOverlaysFor(idx);
    commitHistory();
  }
  $("#edPropName")?.addEventListener("change", (e) => {
    const act = S.activeField;
    if (!act) return;
    const renamed = act.isNew ? renameNewField(act.f, e.target.value) : renameExistingField(act.f, e.target.value);
    if (renamed) {
      const idx = displayIdxForOrig(act.f.page);
      if (idx >= 0) drawOverlaysFor(idx);
      showFieldProps();
      commitHistory();
    } else {
      e.target.value = act.f.name;
    }
  });
  $("#edPropFontSize")?.addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    applyFieldStyle({ font_size: Number.isNaN(v) ? 0 : clamp(v, 0, 72) });
  });
  $("#edPropTextColor")?.addEventListener("change", (e) => applyFieldStyle({ text_color: e.target.value }));
  $("#edPropBorderColor")?.addEventListener("change", (e) => {
    if ($("#edPropUseBorder")?.checked) applyFieldStyle({ border_color: e.target.value });
  });
  $("#edPropUseBorder")?.addEventListener("change", (e) => {
    applyFieldStyle({ border_color: e.target.checked ? ($("#edPropBorderColor")?.value || "#000000") : null });
  });
  function alignActiveField(pos) {
    const act = S.activeField;
    if (!act) return;
    const { f, getRect, setRect } = act;
    const info = S.docInfo.pages[f.page];
    const r = [...getRect()];
    const w = r[2] - r[0], h = r[3] - r[1];
    if (pos === "left") { r[0] = 0; r[2] = w; }
    else if (pos === "center-x") { r[0] = (info.width - w) / 2; r[2] = r[0] + w; }
    else if (pos === "right") { r[2] = info.width; r[0] = r[2] - w; }
    else if (pos === "top") { r[1] = 0; r[3] = h; }
    else if (pos === "center-y") { r[1] = (info.height - h) / 2; r[3] = r[1] + h; }
    else if (pos === "bottom") { r[3] = info.height; r[1] = r[3] - h; }
    setRect(r.map(round2));
    const idx = displayIdxForOrig(f.page);
    if (idx >= 0) drawOverlaysFor(idx);
    commitHistory();
  }
  for (const b of $$("[data-align]")) {
    b.addEventListener("click", () => alignActiveField(b.dataset.align));
  }
  function uniqueNewFieldName(base) {
    const taken = new Set([
      ...(S.docInfo?.fields || []).map((x) => x.name),
      ...S.newFields.map((n) => n.name),
    ]);
    let name = String(base || "field_copy").replace(/[^A-Za-z0-9_.\-]/g, "_") || "field_copy";
    if (!taken.has(name)) return name;
    let i = 2;
    while (taken.has(`${name}_${i}`)) i++;
    return `${name}_${i}`;
  }
  function duplicateActiveField() {
    const act = S.activeField;
    if (!act) return;
    const f = act.f, isNew = act.isNew;
    const info = S.docInfo.pages[f.page];
    const cur = isNew ? f.rect : (S.fieldRects[f.name] || f.rect);
    const w = cur[2] - cur[0], h = cur[3] - cur[1];
    const x0 = clamp(cur[0] + 14, 0, Math.max(0, info.width - w));
    const y0 = clamp(cur[1] + 14, 0, Math.max(0, info.height - h));
    const style = isNew
      ? { font_size: f.font_size, text_color: f.text_color, border_color: f.border_color }
      : {
          font_size: S.fieldStyles[f.name]?.font_size ?? f.font_size,
          text_color: S.fieldStyles[f.name]?.text_color ?? f.text_color,
          border_color: S.fieldStyles[f.name]?.border_color ?? f.border_color,
        };
    const rect = [round2(x0), round2(y0), round2(x0 + w), round2(y0 + h)];
    const nf = {
      id: "nf" + ++nfSeq, name: uniqueNewFieldName(f.name + "_copy"),
      kind: f.kind, type: f.type, multiline: !!f.multiline, page: f.page,
      rect: [...rect], origRect: [...rect], options: [...(f.options || [])],
      value: isNew ? f.value : (S.fieldsValues[f.name] ?? ""), moved: false, ...style,
    };
    S.newFields.push(nf);
    const idx = displayIdxForOrig(f.page);
    if (idx >= 0) drawOverlaysFor(idx);
    const holder = pagesCol ? pagesCol.querySelector(`.ed-field[data-field-key="${nf.id}"]`) : null;
    S.activeField = { f: nf, isNew: true, holder, getRect: () => nf.rect, setRect: (r) => applyNewFieldRect(nf, holder, r) };
    showFieldProps();
    commitHistory();
    setStatus("ok", `Duplicated as new field "${nf.name}" — drag it where you need it.`);
  }
  $("#edPropDuplicateBtn")?.addEventListener("click", duplicateActiveField);
  $("#edPropDeleteBtn")?.addEventListener("click", () => deleteActiveField());

  /* ---------- thumbnails & page manager ---------- */
  function clampCurrent() {
    S.current = clamp(S.current, 0, Math.max(0, S.pages.length - 1));
  }

  /* Lazy thumbnail loading: only pages scrolled near the sidebar render. */
  let thumbObserver = null;
  function loadThumb(img) {
    if (!img || img.src) return;
    const orig = Number(img.dataset.orig);
    const info = S.docInfo?.pages[orig];
    if (!info) return;
    renderRequest(orig, clamp(170 / info.width, 0.2, 2))
      .then((url) => { img.src = url; })
      .catch(() => { /* leave placeholder */ });
  }
  function ensureThumbObserver() {
    if (thumbObserver || !("IntersectionObserver" in window)) return;
    thumbObserver = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.isIntersecting) {
          thumbObserver.unobserve(en.target);
          loadThumb(en.target);
        }
      }
    }, { rootMargin: "300px" });
  }
  function markCurrentThumb() {
    const box = $("#edThumbs");
    if (!box) return;
    for (const t of $$(".ed-thumb", box)) {
      t.classList.toggle("is-current", Number(t.dataset.idx) === S.current);
    }
    const cur = box.querySelector(`.ed-thumb[data-idx="${S.current}"]`);
    if (cur) cur.scrollIntoView({ block: "nearest" });
  }

  async function renderThumbs() {
    ensureThumbObserver();
    const box = $("#edThumbs");
    box.innerHTML = "";
    if (!S.pages.length) {
      box.innerHTML = '<p class="loading">Open a PDF to see its pages here.</p>';
      return;
    }
    S.pages.forEach((entry, idx) => {
      const info = S.docInfo.pages[entry.orig];
      const d = document.createElement("div");
      d.className = "ed-thumb" + (idx === S.current ? " is-current" : "");
      d.dataset.idx = String(idx);
      d.draggable = true;
      d.title = "Drag to reorder — click to open this page";
      const imgWrap = document.createElement("div");
      imgWrap.className = "ed-thumb-imgwrap";
      const img = document.createElement("img");
      img.alt = `Page ${entry.orig + 1}`;
      img.dataset.orig = String(entry.orig);
      imgWrap.appendChild(img);
      if (entry.rotation) {
        const badge = document.createElement("span");
        badge.className = "ed-thumb-rotbadge";
        badge.textContent = `⟳ +${entry.rotation}°`;
        imgWrap.appendChild(badge);
      }
      const meta = document.createElement("div");
      meta.className = "ed-thumb-meta";
      const label = document.createElement("span");
      label.textContent = `Page ${idx + 1} · orig ${entry.orig + 1}`;
      const incLabel = document.createElement("label");
      const inc = document.createElement("input");
      inc.type = "checkbox";
      inc.checked = entry.include;
      inc.className = "ed-thumb-include";
      inc.dataset.idx = String(idx);
      incLabel.append(inc, document.createTextNode("include"));
      meta.append(label, incLabel);
      const actions = document.createElement("div");
      actions.className = "ed-thumb-actions";
      for (const [act, txt, title] of [
        ["rotate", "⟳", "Rotate 90° clockwise"],
        ["dup", "Duplicate", "Duplicate this page"],
        ["del", "Delete", "Delete this page"],
      ]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-ghost";
        b.dataset.act = act;
        b.dataset.idx = String(idx);
        b.textContent = txt;
        b.title = title;
        actions.appendChild(b);
      }
      d.append(imgWrap, meta, actions);
      box.appendChild(d);
      if (thumbObserver) thumbObserver.observe(img);
      else loadThumb(img);
    });
    updateNavLabels();
  }

  async function refreshPages(keepEntry = null) {
    clampCurrent();
    if (keepEntry) {
      const i = S.pages.indexOf(keepEntry);
      if (i >= 0) S.current = i;
    }
    renderThumbs();
    await renderCurrentPage();
    const slot = slotEl(S.current);
    if (slot) slot.scrollIntoView({ block: "center" });
    commitHistory();
  }

  function rotateEntry(idx) {
    const entry = S.pages[idx];
    if (!entry) return;
    entry.rotation = (entry.rotation + 90) % 360;
    renderThumbs();
    commitHistory();
  }

  function duplicateEntry(idx) {
    const entry = S.pages[idx];
    if (!entry) return;
    S.pages.splice(idx + 1, 0, { orig: entry.orig, rotation: entry.rotation, include: true });
    refreshPages();
  }

  function deleteEntry(idx) {
    if (S.pages.length <= 1) return;
    if (!confirm(`Delete page ${idx + 1} from the output PDF?`)) return;
    S.pages.splice(idx, 1);
    refreshPages();
  }

  async function gotoPage(idx) {
    if (!S.pages.length) return;
    S.current = clamp(idx, 0, S.pages.length - 1);
    ensureWindow(S.current);
    markCurrentThumb();
    updateNavLabels();
    const slot = slotEl(S.current);
    if (slot) slot.scrollIntoView({ block: "center" });
    loadPageImage(S.current);
  }

  $("#edThumbs").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (btn) {
      const idx = Number(btn.dataset.idx);
      if (btn.dataset.act === "rotate") rotateEntry(idx);
      else if (btn.dataset.act === "dup") duplicateEntry(idx);
      else if (btn.dataset.act === "del") deleteEntry(idx);
      return;
    }
    if (e.target.closest(".ed-thumb-include")) return;
    const thumb = e.target.closest(".ed-thumb");
    if (!thumb) return;
    await gotoPage(Number(thumb.dataset.idx));
  });

  $("#edThumbs").addEventListener("change", (e) => {
    const inc = e.target.closest(".ed-thumb-include");
    if (!inc) return;
    const entry = S.pages[Number(inc.dataset.idx)];
    if (entry) { entry.include = inc.checked; commitHistory(); }
  });

  // drag-to-reorder thumbnails
  $("#edThumbs").addEventListener("dragstart", (e) => {
    const thumb = e.target.closest(".ed-thumb");
    if (!thumb) return;
    S.dragIndex = Number(thumb.dataset.idx);
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", String(S.dragIndex)); } catch (_) { /* ignore */ }
  });
  $("#edThumbs").addEventListener("dragover", (e) => {
    const thumb = e.target.closest(".ed-thumb");
    $$(".ed-thumb", $("#edThumbs")).forEach((t) => t.classList.remove("ed-drop-before", "ed-drop-after"));
    if (!thumb || S.dragIndex == null) return;
    e.preventDefault();
    const r = thumb.getBoundingClientRect();
    const horizontal = getComputedStyle($("#edThumbs")).flexDirection === "row";
    const before = horizontal ? (e.clientX < r.left + r.width / 2) : (e.clientY < r.top + r.height / 2);
    thumb.classList.add(before ? "ed-drop-before" : "ed-drop-after");
    thumb.dataset.dropBefore = before ? "1" : "0";
  });
  $("#edThumbs").addEventListener("drop", async (e) => {
    const thumb = e.target.closest(".ed-thumb");
    $$(".ed-thumb", $("#edThumbs")).forEach((t) => t.classList.remove("ed-drop-before", "ed-drop-after"));
    if (!thumb || S.dragIndex == null) return;
    e.preventDefault();
    const from = S.dragIndex;
    let to = Number(thumb.dataset.idx);
    if (thumb.dataset.dropBefore !== "1") to += 1;
    S.dragIndex = null;
    const [moved] = S.pages.splice(from, 1);
    if (to > from) to -= 1;
    S.pages.splice(clamp(to, 0, S.pages.length), 0, moved);
    await refreshPages(moved);
  });
  $("#edThumbs").addEventListener("dragend", () => {
    S.dragIndex = null;
    $$(".ed-thumb", $("#edThumbs")).forEach((t) => t.classList.remove("ed-drop-before", "ed-drop-after"));
  });

  $("#edRotateBtn").addEventListener("click", () => rotateEntry(S.current));
  $("#edDuplicateBtn").addEventListener("click", () => duplicateEntry(S.current));
  $("#edDeletePageBtn").addEventListener("click", () => deleteEntry(S.current));
  $("#edMoveLeftBtn").addEventListener("click", async () => {
    if (S.current <= 0) return;
    const [entry] = S.pages.splice(S.current, 1);
    S.pages.splice(S.current - 1, 0, entry);
    await refreshPages(entry);
  });
  $("#edMoveRightBtn").addEventListener("click", async () => {
    if (S.current >= S.pages.length - 1) return;
    const [entry] = S.pages.splice(S.current, 1);
    S.pages.splice(S.current + 1, 0, entry);
    await refreshPages(entry);
  });

  /* ---------- search & redact-all ---------- */
  function updateSearchUI() {
    const matches = filteredMatches();
    const has = matches.length > 0;
    $("#edSearchInfo").textContent = has
      ? `${S.searchCursor + 1} of ${matches.length} match${matches.length === 1 ? "" : "es"}`
      : (S.searchMatches.length ? "Matches only on removed pages" : "");
    $("#edSearchPrev").disabled = !has;
    $("#edSearchNext").disabled = !has;
    $("#edRedactAllBtn").disabled = !has;
    $("#edSearchClear").disabled = !S.searchMatches.length;
  }

  async function jumpToMatch(idx) {
    const matches = filteredMatches();
    if (!matches.length) return;
    S.searchCursor = ((idx % matches.length) + matches.length) % matches.length;
    const m = matches[S.searchCursor];
    const entryIdx = S.pages.findIndex((p) => p.orig === m.page);
    updateSearchUI();
    if (entryIdx >= 0) await gotoPage(entryIdx);
    drawOverlays();
  }

  async function doSearch() {
    if (!S.file) { setStatus("warn", "Open a PDF first, then search it."); return; }
    const q = $("#edSearchInput").value.trim();
    if (!q) { setStatus("warn", "Type the text you want to search for."); return; }
    try {
      const form = new FormData();
      form.append("file", S.file, S.fileName);
      form.append("query", q);
      const res = await fetch("/api/editor/search", { method: "POST", body: form });
      if (!res.ok) throw new Error(await errorDetail(res));
      const j = await res.json();
      S.searchMatches = j.matches || [];
      S.searchCursor = -1;
      updateSearchUI();
      if (!S.searchMatches.length) {
        setStatus("warn", `No matches for “${q}” in this PDF.`);
        drawOverlays();
        return;
      }
      setStatus("ok", `Found ${S.searchMatches.length} match${S.searchMatches.length === 1 ? "" : "es"} for “${q}”. Use ↑ / ↓ to jump between them, or redact them all at once.`);
      await jumpToMatch(0);
    } catch (err) {
      showError(err, "Search failed");
    }
  }

  function clearSearch() {
    S.searchMatches = [];
    S.searchCursor = -1;
    updateSearchUI();
    drawOverlays();
  }

  /* ---------- toolbar & file bindings ---------- */
  for (const b of $$(".ed-tool")) {
    b.addEventListener("click", () => setTool(b.dataset.tool));
  }

  $("#edFileInput").addEventListener("change", (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) loadFile(f, f.name);
  });
  $("#edFileInput2").addEventListener("change", (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) loadFile(f, f.name);
  });
  $("#edTemplateBtn").addEventListener("click", openTemplate);
  $("#edTemplateBtn2").addEventListener("click", openTemplate);
  $("#edLastFilledBtn").addEventListener("click", () => {
    if (window.__lastFilledPdfBlob) {
      loadFile(window.__lastFilledPdfBlob, window.__lastFilledPdfName || "Filled_Form.pdf", null, { fromFiller: true });
    } else if (S.idbLastFilled?.blob) {
      loadFile(S.idbLastFilled.blob, S.idbLastFilled.name || "Filled_Form.pdf", null, { fromFiller: true });
    }
  });
  window.addEventListener("filledpdfready", updateLastFilledBtn);
  updateLastFilledBtn();
  /* Refresh the stored filled PDF; optionally load it straight away.
     Used on page load (?open=filled from the Form Filler's PDF Editor
     link) and when the Form Filler tab broadcasts a newer filled PDF. */
  async function refreshIdbLastFilled({ autoLoad = false } = {}) {
    const v = await idbLoadLastFilled();
    if (!v?.blob) return null;
    S.idbLastFilled = v;
    updateLastFilledBtn();
    if (autoLoad && !S.file) {
      await loadFile(v.blob, v.name || "Filled_Form.pdf", null, { fromFiller: true });
    } else if (autoLoad && S.file) {
      setStatus("ok", `A newer filled PDF ("${v.name || "Filled_Form.pdf"}") is ready — click "Open last filled PDF" in the sidebar to edit it (your current edits stay until you do).`);
    }
    return v;
  }
  if (new URLSearchParams(location.search).get("open") !== "filled") {
    idbLoadSession().then((v) => {
      if (!v?.file || S.file) return;
      S.savedSession = v;
      const when = v.ts ? new Date(v.ts).toLocaleString() : "";
      const txt = $("#edRestoreText");
      if (txt) txt.textContent = `Unfinished session found: "${v.fileName || "document.pdf"}"${when ? ` (saved ${when})` : ""} — resume where you left off?`;
      const banner = $("#edRestoreBanner");
      if (banner) banner.hidden = false;
    });
  }
  $("#edRestoreResumeBtn")?.addEventListener("click", async () => {
    const v = S.savedSession || await idbLoadSession();
    const banner = $("#edRestoreBanner");
    if (banner) banner.hidden = true;
    if (v?.file) loadFile(v.file, v.fileName || "document.pdf", v);
  });
  $("#edRestoreDiscardBtn")?.addEventListener("click", () => {
    clearSavedSession();
    S.savedSession = null;
    const banner = $("#edRestoreBanner");
    if (banner) banner.hidden = true;
  });
  refreshIdbLastFilled();
  if (new URLSearchParams(location.search).get("open") === "filled") {
    // Opened from Form Filler with data filled in: the parent tab stored
    // the filled PDF before navigating here — load it (brief retry loop
    // in case the write lands a moment after this page starts).
    (async () => {
      for (let i = 0; i < 25 && !S.file; i++) {
        if (await refreshIdbLastFilled({ autoLoad: true })) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      if (!S.file) {
        setStatus("warn", "No filled PDF arrived from Form Filler yet — fill the form there and click PDF Editor again, generate one with Download, or open any PDF here.");
      }
    })();
  }
  try {
    const bc = new BroadcastChannel("formfiller.lastfilled");
    // Only react to the Form Filler's "updated" (new filled PDF). Our own
    // "editor-handoff" posts also reach this listener (other BC objects in
    // the same page receive them) and must not overwrite the download status.
    bc.onmessage = (e) => { if (e.data === "updated") refreshIdbLastFilled({ autoLoad: true }); };
  } catch (_) { /* BroadcastChannel unsupported: button still works on reload */ }

  $("#edMergeInput").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f || !S.file) return;
    if (S.annotations.length && !confirm("Merging will reload the document and discard your current edits. Continue?")) return;
    const btn = e.target.closest("label");
    try {
      setStatus("", "");
      const form = new FormData();
      form.append("file", S.file, S.fileName);
      form.append("extra", f, f.name);
      const res = await fetch("/api/editor/merge", { method: "POST", body: form });
      if (!res.ok) throw new Error(await errorDetail(res));
      const blob = await res.blob();
      await loadFile(blob, `${baseName()}_merged.pdf`, null, { fromFiller: S.fromFiller });
      setStatus("ok", `Merged “${f.name}” — the combined PDF is now open.`);
    } catch (err) {
      showError(err, "Merge failed");
    } finally {
      if (btn) btn.style.opacity = "";
    }
  });

  // drag & drop a PDF anywhere in the editor tab
  view.addEventListener("dragover", (e) => { e.preventDefault(); view.classList.add("ed-dragover"); });
  view.addEventListener("dragleave", () => view.classList.remove("ed-dragover"));
  view.addEventListener("drop", (e) => {
    e.preventDefault();
    view.classList.remove("ed-dragover");
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") {
      setStatus("warn", "Please drop a PDF file.");
      return;
    }
    loadFile(f, f.name);
  });

  $("#edPrevPage").addEventListener("click", () => gotoPage(S.current - 1));
  $("#edNextPage").addEventListener("click", () => gotoPage(S.current + 1));
  $("#edZoomIn").addEventListener("click", () => zoomBy(0.15));
  $("#edZoomOut").addEventListener("click", () => zoomBy(-0.15));
  $("#edZoomFit").addEventListener("click", () => setZoomMode("fit-width"));
  $("#edZoomFitPage")?.addEventListener("click", () => setZoomMode("fit-page"));
  // Floating canvas zoom toolbar (mirrors the sidebar zoom controls).
  $("#edCanvasZoomIn")?.addEventListener("click", () => zoomBy(0.15));
  $("#edCanvasZoomOut")?.addEventListener("click", () => zoomBy(-0.15));
  $("#edCanvasZoomLabel")?.addEventListener("click", () => setZoomMode("fit-width"));
  $("#edCanvasFitWidth")?.addEventListener("click", () => setZoomMode("fit-width"));
  $("#edCanvasFitPage")?.addEventListener("click", () => setZoomMode("fit-page"));
  // Double-click empty canvas: zoom in (anchored), double-click again resets.
  pagesCol?.addEventListener("dblclick", (e) => {
    if (e.target.closest && e.target.closest(".ed-field, .ed-ann, input, textarea, select")) return;
    const point = { x: e.clientX, y: e.clientY };
    if (S.zoomMode === "fit-width" && S.zoomFactor === 1) zoomBy(0.5, point);
    else setZoomMode("fit-width", point);
  });
  /* Toggling the overlays also changes which page image is needed (with
     overlays on, the render must exclude the widgets' printed appearances
     to avoid drawing each value twice), so reload images, not just redraw. */
  $("#edShowFields").addEventListener("change", () => applyZoom());
  $("#edResetFieldsBtn")?.addEventListener("click", () => {
    if (!Object.keys(S.fieldMoves).length && !S.newFields.some((n) => n.moved)) return;
    S.fieldMoves = {};
    for (const f of S.docInfo?.fields || []) S.fieldRects[f.name] = [...f.rect];
    for (const nf of S.newFields) { nf.rect = [...nf.origRect]; nf.moved = false; }
    updateResetFieldsBtn();
    drawOverlays();
    commitHistory();
    setStatus("ok", "Field positions and sizes reset to their originals. (Added fields stay — use ✕ on a field to delete it.)");
  });

  /* ---------- add a new form field ---------- */
  let nfSeq = 0;
  function syncNewFieldTypeUI() {
    const type = $("#edNewFieldType")?.value || "text";
    const row = $("#edNewFieldOptionsRow");
    if (row) row.style.display = (type === "choice" || type === "radio") ? "" : "none";
  }
  $("#edNewFieldType")?.addEventListener("change", syncNewFieldTypeUI);
  syncNewFieldTypeUI();

  function createNewField() {
    const entry = currentEntry();
    const info = currentPageInfo();
    if (!entry || !info) { setStatus("warn", "Open a PDF first, then add fields to its current page."); return; }
    const type = $("#edNewFieldType")?.value || "text";
    const kind = type === "multiline" ? "text" : type;
    const typeLabel = { text: "Text", multiline: "Text (multiline)", checkbox: "CheckBox", choice: "ComboBox", radio: "RadioButton" }[type] || "Text";
    const taken = new Set([
      ...(S.docInfo?.fields || []).map((x) => x.name),
      ...S.newFields.map((n) => n.name),
    ]);
    const base = { text: "new_text", multiline: "new_text_multiline", checkbox: "new_checkbox", choice: "new_choice", radio: "new_radio" }[type] || "new_field";
    const typedName = String($("#edNewFieldName")?.value || "").trim().replace(/[^A-Za-z0-9_.\-]/g, "_");
    let name = typedName || base;
    if (taken.has(name)) {
      let i = 2;
      while (taken.has(`${name}_${i}`)) i++;
      name = `${name}_${i}`;
    }
    const nameWasAuto = !typedName || name !== typedName;
    let options = [];
    if (kind === "choice" || kind === "radio") {
      options = String($("#edNewFieldOptions")?.value || "")
        .split(",").map((s) => s.trim()).filter(Boolean);
      if (!options.length) options = kind === "radio" ? ["Option 1", "Option 2"] : ["Option 1"];
    }
    const cx = info.width / 2, cy = info.height / 2;
    const sizes = {
      text: [180, 22], multiline: [200, 56], checkbox: [22, 22],
      choice: [180, 24], radio: [200, 24 * options.length],
    };
    const [w, h] = sizes[type] || sizes.text;
    const x0 = clamp(cx - w / 2, 0, Math.max(0, info.width - w));
    const y0 = clamp(cy - h / 2, 0, Math.max(0, info.height - h));
    const rect = [round2(x0), round2(y0), round2(x0 + w), round2(y0 + h)];
    const nf = {
      id: "nf" + ++nfSeq, name, kind, type: typeLabel,
      multiline: type === "multiline", page: entry.orig,
      rect: [...rect], origRect: [...rect], options,
      value: kind === "checkbox" ? false : "", moved: false,
    };
    S.newFields.push(nf);
    // Clear the Add box so the next typed name is used as-is (leaving the
    // created name there made the next typed name collide and auto-suffix).
    if ($("#edNewFieldName")) $("#edNewFieldName").value = "";
    drawOverlays();
    const holder = pagesCol ? pagesCol.querySelector(`.ed-field[data-field-key="${nf.id}"]`) : null;
    if (holder) {
      S.activeField = { f: nf, isNew: true, holder, getRect: () => nf.rect, setRect: (r) => applyNewFieldRect(nf, holder, r) };
      showFieldProps();
      if (nameWasAuto) {
        // No name was typed: jump straight to renaming in Field properties.
        const pn = $("#edPropName");
        if (pn) { pn.focus(); pn.select(); }
      } else {
        const inp = holder.querySelector(".ed-field-input");
        if (inp) inp.focus();
      }
    }
    commitHistory();
    setStatus("ok", `Added ${typeLabel} field "${name}" to page ${entry.orig + 1} — drag its ⠿ grip to move, corner to resize, rename it in Field properties below, ✕ to delete. Type a value into it, then Download edited PDF.`);
  }
  $("#edAddFieldBtn")?.addEventListener("click", createNewField);

  $("#edSearchBtn").addEventListener("click", doSearch);
  $("#edSearchInput").addEventListener("keydown", (e) => { if (e.key === "Enter") doSearch(); });
  $("#edSearchNext").addEventListener("click", () => jumpToMatch(S.searchCursor + 1));
  $("#edSearchPrev").addEventListener("click", () => jumpToMatch(S.searchCursor - 1));
  $("#edSearchClear").addEventListener("click", clearSearch);
  $("#edRedactAllBtn").addEventListener("click", () => {
    const matches = filteredMatches();
    let added = 0;
    for (const m of matches) {
      const exists = S.annotations.some((a) =>
        a.type === "redact" && a.page === m.page &&
        a.rect[0] === m.rect[0] && a.rect[1] === m.rect[1] && a.rect[2] === m.rect[2] && a.rect[3] === m.rect[3]);
      if (!exists) {
        S.annotations.push({ id: nextAnnId(), type: "redact", page: m.page, rect: [...m.rect] });
        added++;
      }
    }
    drawOverlays();
    if (added) commitHistory();
    setStatus("ok", `${added} area${added === 1 ? "" : "s"} marked for redaction. Download the edited PDF to remove that text permanently.`);
  });

  $("#edUndoBtn").addEventListener("click", () => { syncTextareas(); undoHistory(); });
  $("#edRedoBtn")?.addEventListener("click", () => { syncTextareas(); redoHistory(); });
  $("#edDeleteAnnBtn").addEventListener("click", () => {
    if (S.selectedId) deleteAnn(S.selectedId);
  });
  $("#edClearBtn").addEventListener("click", () => {
    if (!S.annotations.length) return;
    if (!confirm("Remove all edits (text boxes, drawings, redactions…)? The PDF itself stays unchanged.")) return;
    S.annotations = [];
    S.selectedId = null;
    drawOverlays();
    commitHistory();
    setStatus("warn", "All edits cleared (Ctrl+Z brings them back). Form field values and page order are kept.");
  });

  function buildOps({ includeAnnotations = true, includeFields = true, order = null } = {}) {
    syncTextareas();
    const ops = {};
    if (includeAnnotations) {
      ops.annotations = S.annotations.map((a) => {
        const { id, ...rest } = a;
        const clean = { ...rest };
        if (clean.rect) clean.rect = clean.rect.map(round2);
        if (clean.points) clean.points = clean.points.map((p) => [round2(p[0]), round2(p[1])]);
        return clean;
      });
    }
    if (includeFields) {
      const deletedOrig = new Set(S.fieldDeletes || []);
      const origOf = (name) => S.docInfo?.fields.find((x) => x.name === name)?.origName || name;
      const alive = (name) => !deletedOrig.has(origOf(name));
      ops.fields = Object.fromEntries(Object.entries(S.fieldsValues).filter(([k]) => alive(k)));
      const moves = Object.fromEntries(Object.entries(S.fieldMoves).filter(([k]) => alive(k)));
      if (Object.keys(moves).length) ops.field_moves = moves;
      const styles = Object.fromEntries(Object.entries(S.fieldStyles).filter(([k]) => alive(k)));
      if (Object.keys(styles).length) ops.field_styles = styles;
      const renames = Object.fromEntries(Object.entries(S.fieldRenames || {}).filter(([orig]) => !deletedOrig.has(orig)));
      if (Object.keys(renames).length) ops.field_renames = renames;
      if (S.fieldDeletes?.length) ops.field_deletes = [...S.fieldDeletes];
      if (S.newFields.length) {
        ops.new_fields = S.newFields.map((nf) => ({
          name: nf.name, kind: nf.kind, page: nf.page,
          rect: nf.rect.map(round2), multiline: !!nf.multiline,
          options: nf.options || [], value: nf.value,
          font_size: nf.font_size || 0,
          text_color: nf.text_color || null, border_color: nf.border_color || null,
        }));
      }
    }
    const entries = order || S.pages;
    ops.page_order = entries.map((p) => p.orig);
    ops.page_rotations = entries.map((p) => p.rotation || 0);
    if ($("#edWatermarkOn").checked && $("#edWatermarkText").value.trim()) {
      ops.watermark = { text: $("#edWatermarkText").value.trim(), pages: "all", font_size: 64, color: "#b9c2d4", rotation: -35 };
    }
    return ops;
  }

  /* ---------- print preview: bake edits, show every output page ---------- */
  async function renderBlobPage(blob, pageIndex, zoom) {
    try {
      const { lib, doc } = await loadPdfJsDocFor(blob);
      const pageBlob = await renderPdfJsPage(lib, doc, pageIndex, zoom, false);
      const url = URL.createObjectURL(pageBlob);
      S.previewUrls.push(url);
      return url;
    } catch (_) {
      const form = new FormData();
      form.append("file", blob, "edited.pdf");
      form.append("page", String(pageIndex));
      form.append("zoom", String(zoom));
      const res = await fetch("/api/editor/render", { method: "POST", body: form });
      if (!res.ok) throw new Error(await errorDetail(res));
      const url = URL.createObjectURL(await res.blob());
      S.previewUrls.push(url);
      return url;
    }
  }
  function printPdfBlob(blob) {
    const url = URL.createObjectURL(blob);
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    iframe.src = url;
    document.body.appendChild(iframe);
    iframe.onload = () => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (_) {
        window.open(url, "_blank");
      }
      setTimeout(() => { iframe.remove(); URL.revokeObjectURL(url); }, 60_000);
    };
  }
  function closePrintPreview() {
    const modal = $("#edPrintPreviewModal");
    if (modal) modal.hidden = true;
    for (const u of S.previewUrls) { try { URL.revokeObjectURL(u); } catch (_) { /* ignore */ } }
    S.previewUrls = [];
    const body = $("#edPrintPreviewPages");
    if (body) body.innerHTML = "";
  }
  async function openPrintPreview() {
    if (!S.file) { setStatus("warn", "Open a PDF first, then preview it."); return; }
    const btn = $("#edPrintPreviewBtn");
    const original = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Preparing preview…"; }
    try {
      if (!S.previewBlob) S.previewBlob = await postApply(buildOps());
      const modal = $("#edPrintPreviewModal");
      const body = $("#edPrintPreviewPages");
      body.innerHTML = "";
      modal.hidden = false;
      const count = S.pages.length;
      const slots = S.pages.map((_, i) => {
        const slot = document.createElement("div");
        slot.className = "ed-print-page";
        const chip = document.createElement("div");
        chip.className = "ed-page-num";
        chip.textContent = `Page ${i + 1} of ${count}`;
        const ph = document.createElement("p");
        ph.className = "loading";
        ph.textContent = "Rendering page…";
        slot.append(chip, ph);
        body.appendChild(slot);
        return { slot, ph };
      });
      await Promise.all(slots.map(async ({ slot, ph }, i) => {
        try {
          const url = await renderBlobPage(S.previewBlob, i, 1.5);
          const img = document.createElement("img");
          img.src = url;
          img.alt = `Print preview page ${i + 1}`;
          ph.replaceWith(img);
          slot.style.minHeight = "0";
        } catch (_) {
          ph.textContent = `Page ${i + 1} could not be previewed (you can still print it).`;
        }
      }));
      // Open at the page currently being viewed in the editor.
      const scrollPreviewToCurrent = () => {
        const slot = slots[clamp(S.current, 0, slots.length - 1)]?.slot;
        if (!slot) { body.scrollTop = 0; return; }
        const bodyRect = body.getBoundingClientRect();
        const slotRect = slot.getBoundingClientRect();
        body.scrollTop += (slotRect.top - bodyRect.top) - 18;
      };
      scrollPreviewToCurrent();
      const closeBtn = modal.querySelector(".ed-print-close");
      if (closeBtn) closeBtn.focus({ preventScroll: true });
      requestAnimationFrame(scrollPreviewToCurrent);
    } catch (err) {
      showError(err, "Could not prepare the print preview");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = original; }
    }
  }
  $("#edPrintPreviewBtn")?.addEventListener("click", openPrintPreview);
  for (const b of $$(".ed-print-close")) {
    b.addEventListener("click", closePrintPreview);
  }
  $("#edPrintPreviewModal")?.addEventListener("click", (e) => {
    if (e.target.id === "edPrintPreviewModal") closePrintPreview();
  });
  $("#edPrintGoBtn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const original = btn.textContent;
    btn.disabled = true; btn.textContent = "Preparing…";
    try {
      if (!S.previewBlob) S.previewBlob = await postApply(buildOps());
      printPdfBlob(S.previewBlob);
      setStatus("ok", "Print dialog opened for the edited PDF.");
    } catch (err) {
      showError(err, "Could not prepare the PDF for printing");
    } finally {
      btn.disabled = false; btn.textContent = original;
    }
  });

  $("#edDownloadBtn").addEventListener("click", async (e) => {
    if (!S.file) { setStatus("warn", "Open a PDF first, then download your edited version."); return; }
    const btn = e.currentTarget;
    const original = btn.textContent;
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      const blob = await postApply(buildOps());
      const filename = `${baseName()}_edited.pdf`;
      downloadBlob(blob, filename);
      const handoff = await publishEditorHandoff({ editedBlob: blob, editedName: filename });
      setStatus("ok", `Edited PDF downloaded: ${filename} (${S.annotations.length} edit(s), ${S.pages.length} page(s)).${handoff.fromFiller ? " Changes saved back to Form Filler." : ""}`);
      edToast("Edited PDF downloaded.");
    } catch (err) {
      showError(err, "Could not save the edited PDF");
    } finally {
      btn.disabled = false; btn.textContent = original;
    }
  });

  // ← Form Filler: bake the current edits and publish them back first,
  // so the Form Filler retains values (and layout, via the edited PDF).
  $("#edBackToFiller")?.addEventListener("click", async (e) => {
    if (!S.file) return; // empty editor: plain navigation
    e.preventDefault();
    setStatus("ok", "Saving your changes back to Form Filler…");
    try {
      const blob = await postApply(buildOps());
      await publishEditorHandoff({ editedBlob: blob, editedName: `${baseName()}_edited.pdf` });
    } catch (_) {
      saveSession();
      await publishEditorHandoff({});
    }
    location.href = "/";
  });

  $("#edExtractBtn").addEventListener("click", async (e) => {
    if (!S.file) { setStatus("warn", "Open a PDF first."); return; }
    const selected = S.pages.filter((p) => p.include);
    if (!selected.length) { setStatus("warn", "Tick at least one page (the “include” box under its thumbnail) to extract."); return; }
    if (S.annotations.length && !confirm(`Extract only the ${selected.length} ticked page(s)? Your annotations/edits will NOT be included in the extracted file.`)) return;
    const btn = e.currentTarget;
    const original = btn.textContent;
    btn.disabled = true; btn.textContent = "Extracting…";
    try {
      const blob = await postApply(buildOps({ includeAnnotations: false, includeFields: false, order: selected }));
      const filename = `${baseName()}_pages.pdf`;
      downloadBlob(blob, filename);
      setStatus("ok", `Extracted ${selected.length} page(s) to ${filename}.`);
    } catch (err) {
      showError(err, "Could not extract those pages");
    } finally {
      btn.disabled = false; btn.textContent = original;
    }
  });

  // keep fit-to-width correct when switching to the editor tab / resizing
  $("#tabEditor")?.addEventListener("click", () => {
    updateLastFilledBtn();
    setTimeout(() => { if (S.file) applyZoom(); }, 60);
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (view.hidden || !S.file) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => applyZoom(), 220);
  });

  /* ---------- sidebar collapse / resize (left options + right Pages) ---------- */
  const edGrid = $("#edGrid") || view;
  function sidebarPref(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : v; } catch (_) { return fallback; }
  }
  function saveSidebarPref(key, val) {
    try { if (val == null) localStorage.removeItem(key); else localStorage.setItem(key, val); } catch (_) { /* ignore */ }
  }
  function refreshPageAfterLayout() {
    setTimeout(() => { if (S.file) applyZoom(); }, 60);
  }
  function applyLeftCollapsed(v) {
    edGrid.classList.toggle("left-collapsed", !!v);
    saveSidebarPref("edSidebar.leftCollapsed", v ? "1" : "0");
  }
  function applyRightCollapsed(v) {
    edGrid.classList.toggle("right-collapsed", !!v);
    saveSidebarPref("edSidebar.rightCollapsed", v ? "1" : "0");
  }
  $("#edCollapseLeftBtn")?.addEventListener("click", () => { applyLeftCollapsed(true); refreshPageAfterLayout(); });
  $("#edExpandLeftBtn")?.addEventListener("click", () => { applyLeftCollapsed(false); refreshPageAfterLayout(); });
  $("#edCollapseRightBtn")?.addEventListener("click", () => { applyRightCollapsed(true); refreshPageAfterLayout(); });
  $("#edExpandRightBtn")?.addEventListener("click", () => { applyRightCollapsed(false); refreshPageAfterLayout(); });

  function bindSidebarResize(handleSel, varName, minW, maxW, invert, fallbackW) {
    const handle = $(handleSel);
    if (!handle) return;
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const cur = parseFloat(getComputedStyle(edGrid).getPropertyValue(varName)) || fallbackW;
      function onMove(ev) {
        const dx = ev.clientX - startX;
        const w = clamp(Math.round(invert ? cur - dx : cur + dx), minW, maxW);
        edGrid.style.setProperty(varName, `${w}px`);
      }
      function onUp() {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        saveSidebarPref(varName, edGrid.style.getPropertyValue(varName));
        refreshPageAfterLayout();
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
    handle.addEventListener("dblclick", () => {
      edGrid.style.removeProperty(varName);
      saveSidebarPref(varName, null);
      refreshPageAfterLayout();
    });
  }
  bindSidebarResize("#edLeftResize", "--ed-left-w", 224, 520, false, 300);
  bindSidebarResize("#edRightResize", "--ed-right-w", 170, 420, true, 214);
  // restore saved widths / collapsed state
  const savedLeftW = sidebarPref("--ed-left-w", null);
  if (savedLeftW) edGrid.style.setProperty("--ed-left-w", savedLeftW);
  const savedRightW = sidebarPref("--ed-right-w", null);
  if (savedRightW) edGrid.style.setProperty("--ed-right-w", savedRightW);
  applyLeftCollapsed(sidebarPref("edSidebar.leftCollapsed", "0") === "1");
  applyRightCollapsed(sidebarPref("edSidebar.rightCollapsed", "0") === "1");

  setTool("select");
  updateNavLabels();
  updateAnnCount();
})();
