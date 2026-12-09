/* Form Filler UI: builds inputs from /api/schema (schema.json served by the
   server), groups them by PDF page, then POSTs values to /api/fill to get
   the filled PDF back as a download / preview. */
"use strict";

const DRAFT_KEY = "formfiller.draft.v1";
const $ = (s, r = document) => r.querySelector(s);

/* Human-readable labels for this template's fields (fallback: humanize name). */
const LABELS = {
  p1_applicant_name: "Applicant name",
  p2_name: "Applicant name",
  p2_address: "Address",
  p2_mobile: "Mobile number",
  p2_email: "Email",
  p2_date: "Date",
  p2_exam_month: "Exam month",
  p2_bottom_name: "Applicant name (at bottom)",
  p3_name: "Applicant name",
  p3_name_english: "Applicant name (in English)",
  p3_father: "Father's name",
  p3_address: "Address",
  p3_exam_passed: "Exam passed",
  p3_dob: "Date of birth",
  p3_height: "Height",
  p3_complexion: "Complexion",
  p3_marks: "Marks",
  p3_blood: "Blood group",
  p3_place_of_birth: "Place of birth",
  p3_mobile_number: "Mobile number",
  p3_email_id: "Email ID",
  p3_practical_work_experience: "Practical work experience",
  p4_name: "Applicant name",
  p4_dob: "Date of birth",
  p4_qual: "Qualification",
  p4_train_dur: "Training duration",
  p4_train_place: "Training place",
  p4_challan_no: "Challan number",
  p4_challan_date: "Challan date",
  p4_state: "State",
  p4_aadhar: "Aadhaar number",
  p4_date: "Date",
  p4_age: "Age",
  p4_applicant_name: "Applicant name",
  p4_father_name: "Father's name",
  p4_applicant_age: "Applicant age",
  p4_business_job: "Business / job",
  p4_addr: "Address",
  p4_mobile_no: "Mobile number",
  p4_email: "Email",
  p4_blood_group: "Blood group",
  p6_decl_name: "Applicant name (declaration)",
  p6_date: "Date",
  p6_decl_father_name: "Father's name",
  p6_age: "Age",
  p6_aadhar: "Aadhaar number",
  p6_address: "Address",
  p7_decl_name: "Applicant name (declaration)",
  p7_date: "Date",
  p7_father_name: "Father's name",
  p7_age: "Age",
  p7_number: "Aadhaar number",
  p7_address: "Address",
  p7_name: "Applicant name",
  p8_name: "Applicant name",
  p8_address: "Address",
  p8_mobile: "Mobile number",
  p8_email: "Email",
  p8_dob: "Date of birth",
};

/* Extra guidance for boxes that are short on the printed form. */
const HINTS = {
  p2_exam_month: "Month only, e.g. “December” — the printed box is short, a year will be clipped.",
  p3_place_of_birth: "Just the place name, e.g. “Ahmedabad” — the printed box is small.",
};

/* Fields that repeat the same person's data on several pages. Typing in one
   (while "Auto-fill repeated fields" is on) copies the value to the rest. */
const SYNC_GROUPS = {
  applicantName: ["p1_applicant_name", "p2_name", "p2_bottom_name", "p3_name", "p4_name",
                  "p4_applicant_name", "p6_decl_name", "p7_decl_name", "p7_name", "p8_name"],
  fatherName: ["p3_father", "p4_father_name", "p6_decl_father_name", "p7_father_name"],
  address: ["p2_address", "p3_address", "p4_addr", "p6_address", "p7_address", "p8_address"],
  mobile: ["p2_mobile", "p3_mobile_number", "p4_mobile_no", "p8_mobile"],
  email: ["p2_email", "p3_email_id", "p4_email", "p8_email"],
  dob: ["p3_dob", "p4_dob", "p8_dob"],
  aadhaar: ["p4_aadhar", "p6_aadhar", "p7_number"],
  blood: ["p3_blood", "p4_blood_group"],
  age: ["p4_age", "p4_applicant_age", "p6_age", "p7_age"],
  formDate: ["p2_date", "p4_date", "p6_date", "p7_date"],
};
const GROUP_OF = {};
for (const [group, names] of Object.entries(SYNC_GROUPS))
  for (const n of names) GROUP_OF[n] = group;

/* Demo data (fake) — handy to check the PDF mapping before real use. */
const DEMO = {
  p1_applicant_name: "आशा रमेश पटेल",
  p2_address: "१२, एम.जी. रोड, अहमदाबाद, गुजरात ३८०००१",
  p2_mobile: "9876543210",
  p2_email: "asha.patel@example.com",
  p3_father: "रमेश पटेल",
  p3_name_english: "Asha Ramesh Patel",
  p3_dob: "17/05/2000",
  p3_height: "१६८ सें.मी.",
  p3_complexion: "गव्हाळ",
  p3_marks: "८५%",
  p3_blood: "बी+",
  p3_place_of_birth: "अहमदाबाद",
  p3_exam_passed: "एच.एस.सी. - २०१८",
  p4_qual: "पदविका",
  p4_train_dur: "सहा महिने",
  p4_train_place: "अहमदाबाद",
  p4_challan_no: "CH-2026-001",
  p4_challan_date: "15/01/2026",
  p4_state: "गुजरात",
  p4_aadhar: "1234 5678 9012",
  p4_business_job: "विद्यार्थिनी",
  p6_date: "08/12/2026",
  p3_practical_work_experience: "१ वर्षाची इंटर्नशिप",
  p2_exam_month: "डिसेंबर",
};

let schema = null;
let fieldsByName = new Map(); // name -> field schema entry

/* ---------- helpers ---------- */
function labelFor(field) {
  if (LABELS[field.name]) return LABELS[field.name];
  const cleaned = field.name.replace(/^p\d+_/, "").replaceAll("_", " ");
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bDob\b/g, "Date of birth").replace(/\bAddr\b/g, "Address")
    .replace(/\bAadhar\b/g, "Aadhaar");
}

function isDateField(field) {
  return /(_dob$|_date$|_date_|^p\d+_date$)/.test(field.name) && !field.options?.length;
}
function isAddressField(field) {
  return /address|_addr$|_addr_/.test(field.name);
}
function isLongField(field) {
  return field.multiline || isAddressField(field) ||
    /experience|business_job|place_of_birth|train_place/.test(field.name);
}
function kindFor(field) {
  if (field.options && field.options.length) return "select";
  if (field.type === "checkbox") return "checkbox";
  if (isDateField(field)) return "date";
  if (isLongField(field)) return "textarea";
  if (/email/.test(field.name)) return "email";
  if (/mobile|_no$|number|aadhar|challan_no/.test(field.name)) return "tel";
  return "text";
}

/* UI (date picker: yyyy-mm-dd) <-> PDF text (dd/mm/yyyy) */
function toPdfValue(field, uiValue) {
  const v = String(uiValue ?? "").trim();
  if (isDateField(field)) {
    const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  return v;
}
function toUiValue(field, value) {
  const v = String(value ?? "");
  if (isDateField(field)) {
    const m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  }
  return v;
}

/* ---------- age calculated from date of birth ---------- */
/* UI date values are yyyy-mm-dd (date picker). Returns completed years
   as of today, or null for empty/invalid/out-of-range dates. */
function ageFromDobUi(uiValue) {
  const m = String(uiValue ?? "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dob = new Date(y, mo - 1, d);
  // Reject rolled-over invalid dates (e.g. 2000-02-31 -> 2000-03-02).
  if (dob.getFullYear() !== y || dob.getMonth() !== mo - 1 || dob.getDate() !== d) return null;
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() < mo - 1 || (now.getMonth() === mo - 1 && now.getDate() < d)) age--;
  return age >= 0 && age <= 150 ? age : null;
}

function setAgeFields(age) {
  for (const name of SYNC_GROUPS.age || []) {
    const input = inputOf(name);
    if (!input) continue;
    input.value = age == null ? "" : String(age);
    refreshFieldState(input);
    const field = fieldsByName.get(name);
    if (field) showFieldError(input, validateField(field, input.value));
  }
}

function syncAgeFromDob(uiValue) {
  setAgeFields(ageFromDobUi(uiValue));
}

/* Bulk loads (demo / JSON / draft): derive age only when no age was supplied,
   so explicit ages in a loaded file are respected. */
function deriveAgeIfMissing() {
  const dobInput = (SYNC_GROUPS.dob || []).map((n) => inputOf(n)).find((i) => i && i.value);
  if (!dobInput) return;
  const anyAge = (SYNC_GROUPS.age || []).map((n) => inputOf(n)).some((i) => i && i.value.trim() !== "");
  if (!anyAge) syncAgeFromDob(dobInput.value);
}

/* Show "Calculated age: N years" under every date-of-birth field. */
function refreshAgeHints() {
  for (const name of SYNC_GROUPS.dob || []) {
    const input = inputOf(name);
    if (!input) continue;
    const hint = input.closest(".field")?.querySelector(".age-hint");
    if (!hint) continue;
    const age = ageFromDobUi(input.value);
    hint.textContent = age == null ? "" : `Calculated age: ${age} year${age === 1 ? "" : "s"}`;
    hint.hidden = age == null;
  }
}

function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", isError);
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => (t.hidden = true), 4200);
}

function setStatus(kind, msg) {
  const box = $("#statusBox");
  if (!msg) { box.hidden = true; box.textContent = ""; return; }
  box.hidden = false;
  box.className = `status-box ${kind}`;
  box.textContent = msg;
}

function inputOf(name) { return $(`[data-field="${CSS.escape(name)}"]`); }

function refreshFieldState(input) {
  const wrap = input.closest(".field");
  if (wrap) wrap.classList.toggle("filled", input.value.trim() !== "");
}

/* ---------- validation ---------- */
function validateField(field, uiValue) {
  const v = String(uiValue ?? "").trim();
  if (field.required && !v) return `${labelFor(field)} is required.`;
  if (!v) return "";
  if (kindFor(field) === "email" || /email/.test(field.name)) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return "Enter a valid email address.";
  }
  // p7_number is the Aadhaar slot on page 7 ("आधार क्रमांक"), despite its name.
  if (/aadhar/.test(field.name) || field.name === "p7_number") {
    const digits = v.replace(/\D/g, "");
    if (digits.length !== 12) return "Aadhaar number must be 12 digits.";
  }
  if (/mobile|_mobile_no|mobile_no/.test(field.name)) {
    const digits = v.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return "Enter a valid mobile number (10 digits).";
  }
  return "";
}

function showFieldError(input, message) {
  const wrap = input.closest(".field");
  if (!wrap) return;
  wrap.classList.toggle("invalid", Boolean(message));
  const err = $(".error", wrap);
  if (err) err.textContent = message;
}

/* ---------- render ---------- */
function buildField(field) {
  const kind = kindFor(field);
  const wrap = document.createElement("div");
  wrap.className = "field" + (kind === "textarea" || isAddressField(field) ? " full" : "");
  wrap.dataset.search = `${labelFor(field)} ${field.name}`.toLowerCase();

  const id = `f-${field.name}`;
  const group = GROUP_OF[field.name];
  const label = document.createElement("label");
  label.htmlFor = id;
  label.innerHTML = `${escapeHtml(labelFor(field))}${field.required ? ' <span class="req">*</span>' : ""}` +
    (group ? `<span class="sync-dot"> · auto-fills ${SYNC_GROUPS[group].length} fields</span>` : "") +
    `<span class="raw-name">${escapeHtml(field.name)}${field.page ? ` · PDF page ${field.page}` : ""}</span>`;
  wrap.appendChild(label);

  let input;
  if (kind === "select") {
    input = document.createElement("select");
    const blank = document.createElement("option"); blank.value = ""; blank.textContent = "— select —";
    input.appendChild(blank);
    for (const opt of field.options) {
      const o = document.createElement("option"); o.value = opt; o.textContent = opt;
      input.appendChild(o);
    }
  } else if (kind === "textarea") {
    input = document.createElement("textarea");
    input.rows = isAddressField(field) ? 2 : 2;
    input.placeholder = `Enter ${labelFor(field).toLowerCase()}…`;
  } else if (kind === "checkbox") {
    input = document.createElement("input"); input.type = "checkbox";
  } else {
    input = document.createElement("input");
    input.type = kind;
    if (kind === "tel") input.inputMode = "tel";
    if (kind === "email") input.inputMode = "email";
    if (/aadhar/.test(field.name) || field.name === "p7_number") { input.placeholder = "12-digit Aadhaar number"; input.inputMode = "numeric"; }
    else if (!isDateField(field)) input.placeholder = `Enter ${labelFor(field).toLowerCase()}…`;
  }
  input.id = id;
  input.dataset.field = field.name;
  if (field.max_length) input.maxLength = field.max_length;
  if (field.read_only) input.readOnly = true;
  if (field.value != null && kind !== "checkbox") input.value = String(field.value);
  wrap.appendChild(input);

  if (HINTS[field.name]) {
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = HINTS[field.name];
    wrap.appendChild(hint);
  }

  if (group === "dob") {
    const ageHint = document.createElement("div");
    ageHint.className = "hint age-hint";
    ageHint.hidden = true;
    wrap.appendChild(ageHint);
  }

  const err = document.createElement("div");
  err.className = "error"; err.setAttribute("aria-live", "polite");
  wrap.appendChild(err);
  return wrap;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderForm() {
  const root = $("#formRoot");
  root.innerHTML = "";

  const byPage = new Map();
  for (const field of schema.fields) {
    const page = field.page ?? "—";
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push(field);
  }
  const pages = [...byPage.keys()].sort((a, b) => {
    const na = Number(a), nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return String(a).localeCompare(String(b));
  });

  const nav = $("#pageNav");
  nav.innerHTML = "";

  for (const page of pages) {
    const fields = byPage.get(page);
    const section = document.createElement("section");
    section.className = "page-section";
    section.id = `page-${page}`;

    const h = document.createElement("h2");
    h.innerHTML = `<span class="page-badge">PAGE ${escapeHtml(page)}</span> Fields on this page`;
    section.appendChild(h);
    const sub = document.createElement("p");
    sub.className = "page-sub";
    sub.textContent = `${fields.length} field${fields.length === 1 ? "" : "s"} — these fill the matching boxes on PDF page ${page}.`;
    section.appendChild(sub);

    const grid = document.createElement("div");
    grid.className = "fields-grid";
    for (const f of fields) grid.appendChild(buildField(f));
    section.appendChild(grid);
    root.appendChild(section);

    const li = document.createElement("li");
    li.innerHTML = `<a href="#page-${escapeHtml(page)}"><span>Page ${escapeHtml(page)}</span><span class="nav-count" data-navcount="${escapeHtml(page)}">0/${fields.length}</span></a>`;
    nav.appendChild(li);
  }
  $("#templateMeta").textContent =
    `${schema.pdf_path || schema.path || "template.pdf"} · ${schema.field_count} fields · ${pages.length} pages`;
}

/* ---------- values in / out ---------- */
function collectValues() {
  const values = {};
  for (const field of schema.fields) {
    const input = inputOf(field.name);
    if (!input) continue;
    const v = kindFor(field) === "checkbox" ? (input.checked ? "Yes" : "") : input.value;
    const pdf = toPdfValue(field, v);
    if (pdf.trim() !== "") values[field.name] = pdf;
  }
  return values;
}

function setValueByName(name, rawValue, { propagate = true } = {}) {
  const field = fieldsByName.get(name);
  const input = inputOf(name);
  if (!field || !input) return;
  const ui = toUiValue(field, rawValue);
  if (kindFor(field) === "checkbox") input.checked = Boolean(rawValue);
  else input.value = ui;
  refreshFieldState(input);
  showFieldError(input, validateField(field, ui));

  if (propagate && $("#syncToggle").checked && GROUP_OF[name]) {
    for (const other of SYNC_GROUPS[GROUP_OF[name]]) {
      if (other === name) continue;
      const otherInput = inputOf(other);
      if (!otherInput) continue;
      otherInput.value = ui;
      refreshFieldState(otherInput);
      const of = fieldsByName.get(other);
      if (of) showFieldError(otherInput, validateField(of, ui));
    }
  }
}

function applyValues(values) {
  let applied = 0;
  for (const [name, v] of Object.entries(values || {})) {
    if (!fieldsByName.has(name)) continue;
    setValueByName(name, v, { propagate: false });
    applied++;
  }
  // Re-propagate sync groups once, so partial JSON still fills repeats.
  if ($("#syncToggle").checked) {
    for (const names of Object.values(SYNC_GROUPS)) {
      const first = names.map((n) => inputOf(n)).find((i) => i && i.value !== "");
      if (first) setValueByName(first.dataset.field, first.value, { propagate: true });
    }
    // Auto-calculate age from the date of birth (unless an age was supplied).
    deriveAgeIfMissing();
  }
  updateProgress();
  saveDraft();
  return applied;
}

/* ---------- progress / draft ---------- */
function filledCount() {
  return [...document.querySelectorAll("[data-field]")].filter((i) => i.value.trim() !== "").length;
}

function updateProgress() {
  const total = document.querySelectorAll("[data-field]").length;
  const done = filledCount();
  $("#filledCount").textContent = `${done} of ${total} filled`;
  $("#progressBar").style.width = total ? `${(done / total) * 100}%` : "0%";

  for (const section of document.querySelectorAll(".page-section")) {
    const inputs = [...section.querySelectorAll("[data-field]")];
    const page = section.id.replace("page-", "");
    const counter = $(`[data-navcount="${CSS.escape(page)}"]`);
    if (counter) counter.textContent = `${inputs.filter((i) => i.value.trim()).length}/${inputs.length}`;
    const link = counter?.closest("a");
    if (link) link.classList.toggle("done", inputs.length > 0 && inputs.every((i) => i.value.trim() !== ""));
  }
  $("#actionHint").textContent = done === 0
    ? "Fill in the fields above, then download your completed PDF."
    : `${done} field${done === 1 ? "" : "s"} filled — you can download a partially filled PDF, or keep going.`;
  refreshAgeHints();
}

function saveDraft() {
  try {
    const uiValues = {};
    for (const field of schema.fields) {
      const i = inputOf(field.name);
      if (i && i.value !== "") uiValues[field.name] = i.value;
    }
    localStorage.setItem(DRAFT_KEY, JSON.stringify(uiValues));
  } catch (_) { /* storage unavailable: ignore */ }
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    applyValues(JSON.parse(raw));
  } catch (_) { /* corrupted draft: ignore */ }
}

/* ---------- generate PDF ---------- */
function validateAll() {
  const problems = [];
  for (const field of schema.fields) {
    const input = inputOf(field.name);
    if (!input) continue;
    const msg = validateField(field, input.value);
    showFieldError(input, msg);
    if (msg) problems.push(`${labelFor(field)} (${field.name}): ${msg}`);
  }
  return problems;
}

function suggestedFilename(values) {
  const name = (values.p1_applicant_name || "").trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "_");
  return name ? `Filled_Form_${name}.pdf` : "Filled_Form.pdf";
}

async function generatePdf(mode) {
  setStatus("", "");
  const problems = validateAll();
  if (problems.length) {
    setStatus("error", `Please fix ${problems.length} field${problems.length === 1 ? "" : "s"} before generating: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? " …" : ""}`);
    toast("Please fix the highlighted fields first.", true);
    return;
  }

  const values = collectValues();
  if (!Object.keys(values).length) {
    setStatus("warn", "The form is empty — fill at least a few fields (try “Demo data”) or the PDF will be blank.");
    return;
  }

  // For preview, open the tab synchronously (popup blockers dislike async opens).
  let previewWin = null;
  if (mode === "preview") {
    previewWin = window.open("", "_blank");
    if (previewWin) previewWin.document.write("<p style='font-family:sans-serif'>Generating filled PDF…</p>");
  }

  const btn = mode === "preview" ? $("#previewBtn") : $("#downloadBtn");
  const original = btn.textContent;
  btn.disabled = true; btn.textContent = "Generating…";

  try {
    const res = await fetch("/api/fill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values, flatten: $("#flattenToggle").checked }),
    });
    if (!res.ok) {
      let detail = `Server error (${res.status})`;
      try { detail = (await res.json()).detail || detail; } catch (_) {}
      throw new Error(detail);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const filename = suggestedFilename(values);

    if (mode === "preview" && previewWin) {
      previewWin.location.href = url;
    } else {
      const a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setStatus("ok", `Filled PDF ready: ${filename} (${Object.keys(values).length} fields filled).`);
    toast("Filled PDF generated.");
  } catch (err) {
    if (previewWin) previewWin.close();
    setStatus("error", `Could not generate the PDF: ${err.message}`);
    toast("Could not generate the PDF.", true);
  } finally {
    btn.disabled = false; btn.textContent = original;
  }
}

/* ---------- events ---------- */
function bindEvents() {
  $("#formRoot").addEventListener("input", (e) => {
    const input = e.target.closest("[data-field]");
    if (!input) return;
    const name = input.dataset.field;
    refreshFieldState(input);
    const field = fieldsByName.get(name);
    if (field) showFieldError(input, validateField(field, input.value));
    if ($("#syncToggle").checked && GROUP_OF[name]) {
      for (const other of SYNC_GROUPS[GROUP_OF[name]]) {
        if (other === name) continue;
        const oi = inputOf(other);
        if (!oi) continue;
        oi.value = input.value;
        refreshFieldState(oi);
        const of = fieldsByName.get(other);
        if (of) showFieldError(oi, validateField(of, oi.value));
      }
      // Keep the age fields in step with the date of birth.
      if (GROUP_OF[name] === "dob") syncAgeFromDob(input.value);
    }
    updateProgress();
    saveDraft();
  });

  $("#syncToggle").addEventListener("change", () => {
    if ($("#syncToggle").checked) {
      // Push each group's first non-empty value into the rest of the group.
      for (const names of Object.values(SYNC_GROUPS)) {
        const first = names.map((n) => inputOf(n)).find((i) => i && i.value !== "");
        if (first) setValueByName(first.dataset.field, first.value, { propagate: true });
      }
      deriveAgeIfMissing();
      updateProgress(); saveDraft();
      toast("Repeated fields will stay in sync.");
    }
  });

  $("#searchInput").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const section of document.querySelectorAll(".page-section")) {
      let anyVisible = false;
      for (const wrap of section.querySelectorAll(".field")) {
        const show = !q || wrap.dataset.search.includes(q);
        wrap.style.display = show ? "" : "none";
        if (show) anyVisible = true;
      }
      section.style.display = anyVisible ? "" : "none";
    }
  });

  $("#downloadBtn").addEventListener("click", () => generatePdf("download"));
  $("#previewBtn").addEventListener("click", () => generatePdf("preview"));

  $("#clearBtn").addEventListener("click", () => {
    if (!Object.keys(collectValues()).length || confirm("Clear all entered data?")) {
      for (const input of document.querySelectorAll("[data-field]")) {
        input.value = "";
        refreshFieldState(input);
        showFieldError(input, "");
      }
      localStorage.removeItem(DRAFT_KEY);
      setStatus("", "");
      updateProgress();
      toast("Form cleared.");
    }
  });

  $("#demoBtn").addEventListener("click", () => {
    applyValues({ ...DEMO });
    setStatus("warn", "Demo (fake) data filled in — use it to check the PDF mapping, then Clear all before real use.");
    toast("Demo data applied.");
  });

  $("#exportJsonBtn").addEventListener("click", () => {
    const values = collectValues();
    const blob = new Blob([JSON.stringify({ values }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "form-data.json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast("Saved form-data.json");
  });

  $("#importJsonInput").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const values = data.values || data;
      const n = applyValues(values);
      if (!n) throw new Error("No recognized field names in that file.");
      toast(`Loaded ${n} field(s) from ${file.name}.`);
    } catch (err) {
      toast(`Could not load that JSON: ${err.message}`, true);
    }
  });
}

/* ---------- boot ---------- */
(async function init() {
  try {
    const res = await fetch("/api/schema");
    if (!res.ok) throw new Error(`Schema request failed (${res.status})`);
    schema = await res.json();
  } catch (err) {
    $("#formRoot").innerHTML = `<p class="loading">Could not load schema.json: ${escapeHtml(err.message)}<br/>Is the server running? Start it with <code>uvicorn main:app --port 8000</code>.</p>`;
    return;
  }
  fieldsByName = new Map(schema.fields.map((f) => [f.name, f]));
  renderForm();
  bindEvents();
  loadDraft();
  updateProgress();
})();
