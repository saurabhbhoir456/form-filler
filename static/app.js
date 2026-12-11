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
let customTemplate = null; // {blob, name, fields, pageCount} when a user PDF is the template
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

/* ---------- Marathi transliteration (English letters -> Devanagari) ---------- */
/* Rule-based phonetic converter (like Google Input Tools): consonant digraphs,
   vowel matras, conjuncts via virama, anusvara for nasal+consonant, plus a
   small dictionary for common proper nouns whose spelling is irregular
   (e.g. "ahmedabad" -> अहमदाबाद). Digits and symbols pass through unchanged. */
const MR_DICT = {
  ahmedabad: "अहमदाबाद", maharashtra: "महाराष्ट्र", gujarat: "गुजरात",
  mumbai: "मुंबई", pune: "पुणे", nagpur: "नागपूर", nashik: "नाशिक",
  thane: "ठाणे", kolhapur: "कोल्हापूर", satara: "सातारा", solapur: "सोलापूर",
  aurangabad: "औरंगाबाद", india: "इंडिया", bharat: "भारत",
  asha: "आशा", ramesh: "रमेश", patel: "पटेल", deshmukh: "देशमुख",
  kulkarni: "कुलकर्णी", joshi: "जोशी", sharma: "शर्मा", kumar: "कुमार",
  january: "जानेवारी", february: "फेब्रुवारी", march: "मार्च", april: "एप्रिल",
  may: "मे", june: "जून", july: "जुलै", august: "ऑगस्ट",
  september: "सप्टेंबर", october: "ऑक्टोबर", november: "नोव्हेंबर", december: "डिसेंबर",
  vidyarthini: "विद्यार्थिनी", vidyarthi: "विद्यार्थी",
  shikshan: "शिक्षण", prashikshan: "प्रशिक्षण",
  shala: "शाला", namaskar: "नमस्कार", pariksha: "परीक्षा",
  paani: "पाणी", purna: "पूर्ण", dhanyavad: "धन्यवाद",
  mg: "एम.जी.", cm: "सें.मी.",
};

function transliterateMrWord(rawWord) {
  const word = String(rawWord || "").toLowerCase();
  if (!word) return rawWord;
  if (MR_DICT[word]) return MR_DICT[word];

  const tokens = [];
  const prev = () => tokens[tokens.length - 1] || null;
  let i = 0;
  while (i < word.length) {
    const rest = word.slice(i);

    // Vocalic "ri" (ऋ/ृ): at word start or right after a consonant.
    if (rest.startsWith("ri") && (!prev() || prev().type === "C") && !/[aeiou]/.test(word[i + 2] || "")) {
      tokens.push({ type: "V", ind: "ऋ", matra: "ृ", key: "ri" }); i += 2; continue;
    }
    if (rest.startsWith("ksh")) { tokens.push({ type: "C", dev: "क्ष" }); i += 3; continue; }
    if (rest.startsWith("chh")) { tokens.push({ type: "C", dev: "छ" }); i += 3; continue; }
    if (rest.startsWith("sh")) {
      const p = prev();
      const dev = p && p.type === "V" && ["ri", "i", "ee", "u", "oo", "uu"].includes(p.key) ? "ष" : "श";
      tokens.push({ type: "C", dev }); i += 2; continue;
    }

    let matched = false;
    for (const [dg, dev, nasal] of [
      ["kh", "ख"], ["gh", "घ"], ["ch", "च"], ["jh", "झ"], ["th", "थ"], ["dh", "ध"],
      ["ph", "फ"], ["bh", "भ"], ["ks", "क्ष"], ["gy", "ज्ञ"], ["ng", "ङ", true],
    ]) {
      if (rest.startsWith(dg)) { tokens.push({ type: "C", dev, nasal: !!nasal }); i += dg.length; matched = true; break; }
    }
    if (matched) continue;

    for (const [dg, ind, matra, key] of [
      ["aa", "आ", "ा", "aa"], ["ee", "ई", "ी", "ee"], ["oo", "ऊ", "ू", "oo"], ["uu", "ऊ", "ू", "uu"],
      ["ai", "ऐ", "ै", "ai"], ["au", "औ", "ौ", "au"], ["ou", "औ", "ौ", "au"],
      ["oa", "ओ", "ो", "o"], ["ea", "ए", "े", "e"],
    ]) {
      if (rest.startsWith(dg)) { tokens.push({ type: "V", ind, matra, key }); i += dg.length; matched = true; break; }
    }
    if (matched) continue;

    const ch = word[i];
    // "y" acting as a vowel after a consonant (happy -> हप्पी, city -> सिटी).
    if (ch === "y" && prev()?.type === "C" &&
        (i === word.length - 1 || /[bcdfghjklmnpqrstvwxz]/.test(word[i + 1] || ""))) {
      tokens.push({ type: "V", ind: "इ", matra: "ी", key: "y" }); i++; continue;
    }
    const singleVowel = {
      a: { ind: "अ", matra: "", key: "a" }, i: { ind: "इ", matra: "ि", key: "i" },
      u: { ind: "उ", matra: "ु", key: "u" }, e: { ind: "ए", matra: "े", key: "e" },
      o: { ind: "ओ", matra: "ो", key: "o" },
    }[ch];
    if (singleVowel) { tokens.push({ type: "V", ...singleVowel }); i++; continue; }

    const cmap = {
      k: "क", g: "ग", j: "ज", t: "ट", d: "ड", n: "न", p: "प", b: "ब", m: "म",
      y: "य", r: "र", l: "ल", v: "व", w: "व", s: "स", h: "ह", f: "फ",
      z: "झ़", q: "क", x: "क्स",
    };
    let dev = cmap[ch];
    if (ch === "c") dev = /[eiy]/.test(word[i + 1] || "") ? "स" : "क";
    // "n" becomes retroflex ण after र/ष/retroflex consonants (krishna -> कृष्ण).
    if (ch === "n" && prev() &&
        ((prev().type === "C" && ["र", "ष", "ट", "ठ", "ड", "ढ"].includes(prev().dev)) ||
         (prev().type === "V" && prev().key === "ri"))) dev = "ण";
    if (dev) { tokens.push({ type: "C", dev, nasal: dev === "न" || dev === "म" || dev === "ण" }); i++; continue; }
    i++; // unknown character: skip
  }

  let out = "", pending = null;
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    // Nasal before a stop/sibilant becomes anusvara on the previous syllable
    // (december -> डिसेंबर, sambandh -> संबंध). Before य/र/ल/व it forms a
    // conjunct instead (dhanyavad -> धन्यवाद, not *धंयवड).
    const nextTok = tokens[idx + 1];
    if (tok.type === "C" && tok.nasal && pending === null && out !== "" &&
        nextTok?.type === "C" &&
        "कखगघचछजझटठडढतथदधपफबभशषसह".includes([...nextTok.dev][0])) {
      out += "ं"; continue;
    }
    if (tok.type === "V") {
      // Standalone single "a" after a consonant: inherent (no matra),
      // except word-finally where it sounds long (asha -> आशा).
      const matra = tok.key === "a"
        ? (pending !== null && idx === tokens.length - 1 ? "ा" : "")
        : tok.matra;
      if (pending !== null) { out += pending + matra; pending = null; }
      else out += tok.ind;
    } else {
      if (pending !== null) out += pending + "्"; // conjunct: add virama
      pending = tok.dev;
    }
  }
  if (pending !== null) out += pending;
  return out || rawWord;
}

function transliterateMrText(text) {
  return String(text || "").replace(/[A-Za-z]+/g, (w) => transliterateMrWord(w));
}

/* Candidate spellings for one typed word: the default transliteration plus
   common Marathi variants users may intend (e.g. typed "pravin" defaults to
   प्रविण, but प्रविण/प्रवीन/प्रवीण are offered too). */
function mrCandidates(word) {
  const base = transliterateMrWord(word);
  const maps = {
    nasalRetro: { "न": "ण" },
    nasalDental: { "ण": "न" },
    longVowels: { "ि": "ी", "ु": "ू" },
    shortVowels: { "ी": "ि", "ू": "ु" },
    retroflexStops: { "त": "ट", "द": "ड", "थ": "ठ", "ध": "ढ" },
    dentalStops: { "ट": "त", "ड": "द", "ठ": "थ", "ढ": "ध" },
    sibilants: { "स": "श", "श": "ष" },
  };
  const applyMap = (s, map) => [...s].map((c) => map[c] || c).join("");
  const out = [], seen = new Set();
  const add = (s) => { if (s && !seen.has(s)) { seen.add(s); out.push(s); } };
  add(base);
  add(applyMap(base, maps.nasalRetro));
  add(applyMap(base, maps.longVowels));
  add(applyMap(applyMap(base, maps.nasalRetro), maps.longVowels)); // e.g. pravin -> प्रवीण
  add(applyMap(base, maps.retroflexStops));
  add(applyMap(base, maps.sibilants));
  for (const key of Object.keys(maps)) add(applyMap(base, maps[key]));
  const keys = Object.keys(maps);
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      add(applyMap(applyMap(base, maps[keys[i]]), maps[keys[j]]));
      if (out.length >= 8) return out;
    }
  }
  return out.slice(0, 8);
}

function isMrEligibleField(field) {
  const kind = kindFor(field);
  return kind === "text" || kind === "textarea";
}

/* Convert every completed Latin word (followed by space/punctuation). */
function convertMrCompletedWords(input) {
  const v = input.value;
  if (!/[A-Za-z]/.test(v)) return;
  const start = input.selectionStart, end = input.selectionEnd;
  const newV = v.replace(/[A-Za-z]+(?=[\s,.;:!?-])/g, (w) => transliterateMrWord(w));
  if (newV === v) return;
  input.value = newV;
  if (start != null && document.activeElement === input) {
    const delta = newV.length - v.length;
    try { input.setSelectionRange(start + delta, (end ?? start) + delta); } catch (_) { /* ignore */ }
  }
}

/* Convert all Latin words (used when the field loses focus). */
function convertMrAllWords(input) {
  const newV = input.value.replace(/[A-Za-z]+/g, (w) => transliterateMrWord(w));
  if (newV !== input.value) input.value = newV;
}

/* Push a field's value into its sync group (and DOB -> age derivation). */
function propagateSyncGroup(input) {
  const name = input.dataset.field;
  if (!$("#syncToggle").checked || !GROUP_OF[name]) return;
  for (const other of SYNC_GROUPS[GROUP_OF[name]]) {
    if (other === name) continue;
    const oi = inputOf(other);
    if (!oi) continue;
    oi.value = input.value;
    refreshFieldState(oi);
    const of = fieldsByName.get(other);
    if (of) showFieldError(oi, validateField(of, oi.value));
  }
  if (GROUP_OF[name] === "dob") syncAgeFromDob(input.value);
}

/* ---------- Marathi typing suggestions popup ---------- */
let mrSuggestEl = null;
let mrSuggestInput = null;
let mrSuggestCandidates = [];
let mrSuggestIndex = 0;
let mrDismissedWord = "";

function hideMrSuggestions() {
  if (mrSuggestEl) mrSuggestEl.hidden = true;
  mrSuggestInput = null;
  mrSuggestCandidates = [];
}

function ensureMrSuggestEl() {
  if (mrSuggestEl) return mrSuggestEl;
  const el = document.createElement("div");
  el.className = "mr-suggest";
  el.hidden = true;
  document.body.appendChild(el);
  mrSuggestEl = el;
  return el;
}

function renderMrSuggestions() {
  const el = ensureMrSuggestEl();
  el.innerHTML = "";
  const label = document.createElement("span");
  label.className = "mr-suggest-label";
  label.textContent = "मराठी suggestions — Tab/Enter निवडा, Esc बंद करा";
  el.appendChild(label);
  mrSuggestCandidates.forEach((cand, idx) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mr-suggest-item" + (idx === mrSuggestIndex ? " is-active" : "");
    b.textContent = cand;
    b.addEventListener("mousedown", (e) => { e.preventDefault(); acceptMrSuggestion(idx); });
    b.addEventListener("mouseenter", () => {
      mrSuggestIndex = idx;
      el.querySelectorAll(".mr-suggest-item").forEach((n, i) =>
        n.classList.toggle("is-active", i === idx));
    });
    el.appendChild(b);
  });
  el.hidden = false;
  if (mrSuggestInput) {
    const r = mrSuggestInput.getBoundingClientRect();
    el.style.left = "0px";
    el.style.top = "0px";
    const w = el.offsetWidth || r.width;
    const h = el.offsetHeight || 80;
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    // Flip above the field when there is not enough room below it.
    const below = r.bottom + 6;
    el.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below}px`;
  }
}

function updateMrSuggestions(input) {
  if (!$("#mrToggle").checked) { hideMrSuggestions(); return; }
  const field = fieldsByName.get(input.dataset.field);
  if (!field || !isMrEligibleField(field)) { hideMrSuggestions(); return; }
  const cursor = input.selectionStart ?? input.value.length;
  const m = input.value.slice(0, cursor).match(/[A-Za-z]+$/);
  const word = m ? m[0] : "";
  if (word.length < 3 || word === mrDismissedWord) { hideMrSuggestions(); return; }
  const candidates = mrCandidates(word);
  if (!candidates.length) { hideMrSuggestions(); return; }
  mrSuggestInput = input;
  mrSuggestCandidates = candidates;
  mrSuggestIndex = 0;
  renderMrSuggestions();
}

function acceptMrSuggestion(index = mrSuggestIndex) {
  const input = mrSuggestInput;
  const cand = mrSuggestCandidates[index];
  if (!input || !cand) return;
  const cursor = input.selectionStart ?? input.value.length;
  const prefix = input.value.slice(0, cursor);
  const m = prefix.match(/[A-Za-z]+$/);
  if (!m) { hideMrSuggestions(); return; }
  const word = m[0];
  input.value = prefix.slice(0, prefix.length - word.length) + cand + input.value.slice(cursor);
  const pos = prefix.length - word.length + cand.length;
  try { input.setSelectionRange(pos, pos); } catch (_) { /* ignore */ }
  hideMrSuggestions();
  // Reuse the normal input pipeline (sync, validation, age, draft save).
  input.dispatchEvent(new Event("input", { bubbles: true }));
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
  if (customTemplate) return; // drafts belong to the built-in template form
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

/* Persist the last generated filled PDF where the standalone PDF Editor
   page (another tab) can load it. Resolves when the write completes so
   callers can navigate the editor tab only after the blob is stored. */
function saveLastFilledToIdb(blob, name) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open("formfiller", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => resolve();
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction("kv", "readwrite");
          tx.objectStore("kv").put({ blob, name, ts: Date.now() }, "lastFilled");
          tx.oncomplete = () => {
            try { new BroadcastChannel("formfiller.lastfilled").postMessage("updated"); } catch (_) { /* ignore */ }
            resolve();
          };
          tx.onerror = () => resolve();
        } catch (_) { resolve(); }
      };
    } catch (_) { resolve(); /* IndexedDB unavailable: editor just won't offer it */ }
  });
}

/* ---------- editor handoff: retain PDF Editor changes here ---------- */
function idbGet(key) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open("formfiller", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        try {
          const get = req.result.transaction("kv", "readonly").objectStore("kv").get(key);
          get.onsuccess = () => resolve(get.result || null);
          get.onerror = () => resolve(null);
        } catch (_) { resolve(null); }
      };
    } catch (_) { resolve(null); }
  });
}

/* Apply a name->value map to whichever form is showing (built-in or
   custom template). Only meaningful values are applied (non-empty text,
   checked checkboxes) so blank fields in the source never wipe entries. */
function applyValuesToCurrentForm(valuesMap) {
  let applied = 0;
  if (customTemplate) {
    for (const f of customTemplate.fields) {
      if (!(f.name in (valuesMap || {}))) continue;
      const v = valuesMap[f.name];
      const meaningful = f.kind === "checkbox" ? !!v : String(v ?? "").trim() !== "";
      if (!meaningful) continue;
      const inp = inputOf(f.name);
      if (!inp) continue;
      if (f.kind === "checkbox") inp.checked = true;
      else inp.value = isDateField(f) ? toUiValue(f, String(v)) : String(v);
      refreshFieldState(inp);
      showFieldError(inp, validateField(f, f.kind === "checkbox" ? "" : inp.value));
      applied++;
    }
    updateProgress();
  } else {
    const meaningful = {};
    for (const [k, v] of Object.entries(valuesMap || {})) {
      if (v === true || String(v ?? "").trim() !== "") meaningful[k] = v;
    }
    applied = applyValues(meaningful);
  }
  return applied;
}

/* If the PDF Editor published changes (Download or ← Form Filler there),
   retain them here: values are applied to the current form, and when the
   editor made layout-level changes the edited PDF is loaded as a custom
   template so its field positions/sizes/added fields/page order survive
   the next Download. Applied once per publish (dedupe by timestamp). */
async function checkEditorHandoff() {
  const h = await idbGet("editorHandoff");
  if (!h || !h.ts || !h.fromFiller) return;
  let last = 0;
  try { last = Number(localStorage.getItem("formfiller.lastEditorHandoffTs") || 0); } catch (_) { /* ignore */ }
  if (h.ts <= last) return;
  try { localStorage.setItem("formfiller.lastEditorHandoffTs", String(h.ts)); } catch (_) { /* ignore */ }
  const applied = h.values ? applyValuesToCurrentForm(h.values) : 0;
  if (h.hasLayoutChanges && h.editedBlob) {
    await loadCustomTemplate(new File([h.editedBlob], h.editedName || "edited.pdf", { type: "application/pdf" }));
    setStatus("ok", "Your PDF Editor changes (layout, added fields and values) are loaded here — Download filled PDF keeps them.");
    return;
  }
  if (applied > 0) {
    setStatus("ok", `Updated with ${applied} value(s) from your PDF Editor edits.`);
  }
}

/* ---------- custom template mode (any PDF with form fields) ---------- */
function requireBuiltinTemplate(what) {
  if (!customTemplate) return false;
  toast(`${what} works with the built-in template — click "Back to built-in template" in the sidebar first.`, true);
  return true;
}

function normalizeCustomField(f) {
  const nf = { ...f, required: false };
  nf.type = f.kind === "checkbox" ? "checkbox" : f.kind;
  if (f.kind === "checkbox") nf.value = !!f.value;
  else if (isDateField(nf)) nf.value = toUiValue(nf, f.value);
  else nf.value = f.value == null ? "" : String(f.value);
  return nf;
}

function renderCustomForm() {
  const root = $("#formRoot");
  root.innerHTML = "";
  const byPage = new Map();
  for (const f of customTemplate.fields) {
    if (!byPage.has(f.page)) byPage.set(f.page, []);
    byPage.get(f.page).push(f);
  }
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const nav = $("#pageNav");
  if (nav) {
    nav.innerHTML = "";
    for (const p of pages) {
      const li = document.createElement("li");

      li.innerHTML = `<a href="#custom-page-${p}"><span>Page ${p + 1}</span><span class="nav-count" data-navcount="custom-${p}">0/${byPage.get(p).length}</span></a>`;
      nav.appendChild(li);
    }
  }
  for (const p of pages) {
    const fields = byPage.get(p);
    const section = document.createElement("section");
    section.className = "page-section";
    section.id = `custom-page-${p}`;
    const h = document.createElement("h2");
    h.innerHTML = `<span class="page-badge">PAGE ${p + 1}</span> Fields on this page`;
    section.appendChild(h);
    const sub = document.createElement("p");
    sub.className = "page-sub";
    sub.textContent = `${fields.length} field${fields.length === 1 ? "" : "s"} from ${customTemplate.name} — values are written into a copy of that PDF.`;
    section.appendChild(sub);
    const grid = document.createElement("div");
    grid.className = "fields-grid";
    for (const f of fields) {
      const wrap = buildField(f);
      if (f.kind === "checkbox" && f.value) {
        const inp = wrap.querySelector("input[type='checkbox']");
        if (inp) inp.checked = true;
      }
      grid.appendChild(wrap);
    }
    section.appendChild(grid);
    root.appendChild(section);
  }
  const meta = $("#templateMeta");
  if (meta) meta.textContent = `${customTemplate.name} · ${customTemplate.fields.length} fields · custom template`;
  const info = $("#customTemplateInfo");
  if (info) {
    info.hidden = false;
    info.textContent = `Custom template: ${customTemplate.name} (${customTemplate.fields.length} fields). Demo data / JSON / Clear apply to the built-in template.`;
  }
  const back = $("#backToBuiltinBtn");
  if (back) back.hidden = false;
}

async function loadCustomTemplate(file) {
  try {
    setStatus("", "");
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch("/api/editor/inspect", { method: "POST", body: form });
    if (!res.ok) {
      let detail = `Server error (${res.status})`;
      try { detail = (await res.json()).detail || detail; } catch (_) {}
      throw new Error(detail);
    }
    const info = await res.json();
    const fields = (info.fields || []).filter((f) => f.kind !== "button").map(normalizeCustomField);
    if (!fields.length) {
      throw new Error("This PDF has no fillable form fields. Add fields to it in the PDF Editor (Add form field), save it, then load that file here as a template.");
    }
    customTemplate = { blob: file, name: file.name, fields, pageCount: info.page_count };
    renderCustomForm();
    const search = $("#searchInput");
    if (search) search.value = "";
    updateProgress();
    setStatus("ok", `Custom template "${file.name}" loaded: ${fields.length} field(s) on ${info.page_count} page(s). Fill them below, then Download filled PDF.`);
    toast("Custom template loaded.");
  } catch (err) {
    setStatus("error", `Could not use that PDF as a template: ${err.message}`);
    toast("Could not use that PDF as a template.", true);
  }
}

function exitCustomTemplate() {
  customTemplate = null;
  const info = $("#customTemplateInfo");
  if (info) info.hidden = true;
  const back = $("#backToBuiltinBtn");
  if (back) back.hidden = true;
  renderForm();
  loadDraft();
  updateProgress();
  setStatus("ok", "Back to the built-in template form.");
}

function collectCustomValues() {
  const values = {};
  for (const f of customTemplate?.fields || []) {
    const inp = inputOf(f.name);
    if (!inp) continue;
    if (f.kind === "checkbox") {
      if (inp.checked) values[f.name] = true;
    } else {
      const pdf = toPdfValue(f, inp.value);
      if (pdf.trim() !== "") values[f.name] = pdf;
    }
  }
  return values;
}

function validateCustomValues() {
  const problems = [];
  for (const f of customTemplate?.fields || []) {
    const inp = inputOf(f.name);
    if (!inp) continue;
    const msg = validateField(f, f.kind === "checkbox" ? "" : inp.value);
    showFieldError(inp, msg);
    if (msg) problems.push(`${labelFor(f)} (${f.name}): ${msg}`);
  }
  return problems;
}

async function generateCustomPdf(mode) {
  setStatus("", "");
  const problems = validateCustomValues();
  if (problems.length) {
    setStatus("error", `Please fix ${problems.length} field${problems.length === 1 ? "" : "s"} before generating: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? " …" : ""}`);
    toast("Please fix the highlighted fields first.", true);
    return;
  }
  const values = collectCustomValues();
  if (!Object.keys(values).length) {
    setStatus("warn", "The custom form is empty — fill at least one field or the PDF will be unchanged.");
    return;
  }
  let previewWin = null;
  if (mode === "preview") {
    previewWin = window.open("", "_blank");
    if (previewWin) previewWin.document.write("<p style='font-family:sans-serif'>Generating filled PDF…</p>");
  }
  const btn = mode === "preview" ? $("#previewBtn") : $("#downloadBtn");
  const original = btn.textContent;
  btn.disabled = true; btn.textContent = "Generating…";
  try {
    const form = new FormData();
    form.append("file", customTemplate.blob, customTemplate.name);
    form.append("operations", JSON.stringify({ fields: values }));
    const res = await fetch("/api/editor/apply", { method: "POST", body: form });
    if (!res.ok) {
      let detail = `Server error (${res.status})`;
      try { detail = (await res.json()).detail || detail; } catch (_) {}
      throw new Error(detail);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const filename = `${customTemplate.name.replace(/\.pdf$/i, "")}_filled.pdf`;
    window.__lastFilledPdfBlob = blob;
    window.__lastFilledPdfName = filename;
    window.dispatchEvent(new CustomEvent("filledpdfready"));
    void saveLastFilledToIdb(blob, filename);
    if (mode === "preview" && previewWin) {
      previewWin.location.href = url;
    } else {
      const a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setStatus("ok", `Filled PDF ready: ${filename} (${Object.keys(values).length} fields filled). Tip: click ▦ PDF Editor above to annotate it.`);
    toast("Filled PDF generated.");
  } catch (err) {
    if (previewWin) previewWin.close();
    setStatus("error", `Could not generate the PDF: ${err.message}`);
    toast("Could not generate the PDF.", true);
  } finally {
    btn.disabled = false; btn.textContent = original;
  }
}

async function generatePdf(mode) {
  if (customTemplate) return generateCustomPdf(mode);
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
    // Keep the generated PDF so the PDF Editor tab can open it directly.
    window.__lastFilledPdfBlob = blob;
    window.__lastFilledPdfName = filename;
    window.dispatchEvent(new CustomEvent("filledpdfready"));
    // Also hand it to the standalone PDF Editor page (separate browser tab)
    // via IndexedDB + BroadcastChannel, since window globals don't cross tabs.
    void saveLastFilledToIdb(blob, filename);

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
    const field = fieldsByName.get(name);
    // Marathi transliteration: convert completed words before syncing.
    if ($("#mrToggle").checked && field && isMrEligibleField(field)) {
      convertMrCompletedWords(input);
    }
    refreshFieldState(input);
    if (field) showFieldError(input, validateField(field, input.value));
    propagateSyncGroup(input);
    updateMrSuggestions(input);
    updateProgress();
    saveDraft();
  });

  // On blur, convert any remaining Latin word (e.g. a single-word field).
  $("#formRoot").addEventListener("focusout", (e) => {
    hideMrSuggestions();
    const input = e.target.closest("[data-field]");
    if (!input || !$("#mrToggle").checked) return;
    const field = fieldsByName.get(input.dataset.field);
    if (!field || !isMrEligibleField(field)) return;
    const before = input.value;
    convertMrAllWords(input);
    if (input.value === before) return;
    refreshFieldState(input);
    showFieldError(input, validateField(field, input.value));
    propagateSyncGroup(input);
    updateProgress();
    saveDraft();
  });

  $("#mrToggle").addEventListener("change", () => {
    const on = $("#mrToggle").checked;
    // Keep the always-visible header button in sync with the sidebar toggle.
    const btn = $("#mrToggleBtn");
    if (btn) {
      btn.textContent = on ? "Type Marathi: ON" : "Type Marathi: OFF";
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    toast(on
      ? "Marathi typing on: type in English letters — words convert to Marathi as you type."
      : "Marathi transliteration off.");
  });

  // Header button mirrors the sidebar toggle (always visible, even when
  // the sidebar extends below the fold on shorter viewports).
  const mrBtn = $("#mrToggleBtn");
  if (mrBtn) {
    mrBtn.addEventListener("click", () => {
      const toggle = $("#mrToggle");
      toggle.checked = !toggle.checked;
      toggle.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  // Suggestion popup keys: arrows move, Tab/Enter picks, Esc dismisses.
  $("#formRoot").addEventListener("keydown", (e) => {
    if (!mrSuggestEl || mrSuggestEl.hidden || e.target !== mrSuggestInput) return;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      mrSuggestIndex = (mrSuggestIndex + 1) % mrSuggestCandidates.length;
      renderMrSuggestions();
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      mrSuggestIndex = (mrSuggestIndex - 1 + mrSuggestCandidates.length) % mrSuggestCandidates.length;
      renderMrSuggestions();
    } else if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      acceptMrSuggestion();
    } else if (e.key === "Escape") {
      e.preventDefault();
      const cursor = mrSuggestInput.selectionStart ?? 0;
      const m = mrSuggestInput.value.slice(0, cursor).match(/[A-Za-z]+$/);
      mrDismissedWord = m ? m[0] : "";
      hideMrSuggestions();
    }
  });
  // Keep the popup attached to its field while scrolling/resizing (e.g.
  // smooth scroll-into-view when tabbing to a field further down the page).
  const repositionMrSuggestions = () => {
    if (mrSuggestEl && !mrSuggestEl.hidden && mrSuggestInput) renderMrSuggestions();
  };
  window.addEventListener("scroll", repositionMrSuggestions, { passive: true });
  window.addEventListener("resize", repositionMrSuggestions);
  window.addEventListener("mousedown", (e) => {
    if (mrSuggestEl && !mrSuggestEl.hidden &&
        !mrSuggestEl.contains(e.target) && e.target !== mrSuggestInput) {
      hideMrSuggestions();
    }
  }, true);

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
    if (requireBuiltinTemplate("Clear all")) return;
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
    if (requireBuiltinTemplate("Demo data")) return;
    applyValues({ ...DEMO });
    setStatus("warn", "Demo (fake) data filled in — use it to check the PDF mapping, then Clear all before real use.");
    toast("Demo data applied.");
  });

  $("#exportJsonBtn").addEventListener("click", () => {
    if (requireBuiltinTemplate("Save JSON")) return;
    const values = collectValues();
    const blob = new Blob([JSON.stringify({ values }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "form-data.json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast("Saved form-data.json");
  });

  /* ---------- Form Filler / PDF Editor tabs ---------- */
  const showAppView = (name) => {
    const editor = name === "editor";
    if (editor && !$("#viewEditor")) return; // editor is a separate page now
    document.body.classList.toggle("editor-mode", editor);
    $("#viewFiller").hidden = editor;
    $("#viewEditor").hidden = !editor;
    $("#fillerActionbar").hidden = editor;
    const pw = $("#progressWrap");
    if (pw) pw.hidden = editor;
    for (const [btn, isThis] of [[$("#tabFiller"), !editor], [$("#tabEditor"), editor]]) {
      if (!btn) continue;
      btn.classList.toggle("is-on", isThis);
      btn.setAttribute("aria-selected", String(isThis));
    }
    window.scrollTo({ top: 0 });
  };
  $("#tabFiller")?.addEventListener("click", () => showAppView("filler"));
  // #tabEditor is an <a> to the standalone /editor.html page. When the form
  // has data filled in, clicking it first generates the filled PDF, stores
  // it for the editor tab, and opens the editor with that PDF loaded and
  // ready to edit. With an empty form it just opens a blank editor.
  const tabEditorEl = $("#tabEditor");
  if (tabEditorEl && tabEditorEl.tagName === "BUTTON") {
    tabEditorEl.addEventListener("click", () => showAppView("editor"));
  }
  tabEditorEl?.addEventListener("click", async (e) => {
    const values = customTemplate ? collectCustomValues() : collectValues();
    if (!Object.keys(values).length) return; // nothing filled: default new-tab open
    const problems = customTemplate ? validateCustomValues() : validateAll();
    if (problems.length) {
      e.preventDefault();
      setStatus("error", `Please fix ${problems.length} field${problems.length === 1 ? "" : "s"} before opening in the PDF Editor: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? " …" : ""}`);
      toast("Please fix the highlighted fields first.", true);
      return;
    }
    e.preventDefault();
    // Open the tab synchronously (popup blockers dislike async opens),
    // show a placeholder, then point it at the editor once the filled
    // PDF has been generated and stored.
    const editorWin = window.open("", "_blank");
    if (editorWin) editorWin.document.write("<p style='font-family:sans-serif'>Generating your filled PDF for the editor…</p>");
    try {
      let blob, filename;
      if (customTemplate) {
        const form = new FormData();
        form.append("file", customTemplate.blob, customTemplate.name);
        form.append("operations", JSON.stringify({ fields: values }));
        const res = await fetch("/api/editor/apply", { method: "POST", body: form });
        if (!res.ok) {
          let detail = `Server error (${res.status})`;
          try { detail = (await res.json()).detail || detail; } catch (_) {}
          throw new Error(detail);
        }
        blob = await res.blob();
        filename = `${customTemplate.name.replace(/\.pdf$/i, "")}_filled.pdf`;
      } else {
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
        blob = await res.blob();
        filename = suggestedFilename(values);
      }
      window.__lastFilledPdfBlob = blob;
      window.__lastFilledPdfName = filename;
      window.dispatchEvent(new CustomEvent("filledpdfready"));
      try { editorWin.document.body.innerHTML = "<p style='font-family:sans-serif'>Opening PDF Editor…</p>"; } catch (_) { /* tab closed/blocked */ }
      // Don't block navigation on the IndexedDB write: it continues in
      // this (still-open) tab, and the editor polls IDB for several
      // seconds after loading with ?open=filled.
      await Promise.race([
        saveLastFilledToIdb(blob, filename),
        new Promise((r) => setTimeout(r, 800)),
      ]);
      const url = "/editor.html?open=filled";
      if (editorWin && !editorWin.closed) editorWin.location.href = url;
      else window.open(url, "_blank");
      toast("Filled PDF opened in the PDF Editor.");
    } catch (err) {
      if (editorWin) editorWin.close();
      setStatus("error", `Could not generate the PDF for the editor: ${err.message}`);
      toast("Could not generate the PDF for the editor.", true);
    }
  });

  // Retain PDF Editor changes: live via BroadcastChannel while this tab
  // is open, and on window focus / page load for tabs opened afterwards.
  try {
    const handoffBc = new BroadcastChannel("formfiller.lastfilled");
    handoffBc.onmessage = (e) => { if (e.data === "editor-handoff") checkEditorHandoff(); };
  } catch (_) { /* ignore */ }
  window.addEventListener("focus", () => { checkEditorHandoff(); });

  $("#customTemplateInput")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) loadCustomTemplate(file);
  });
  $("#backToBuiltinBtn")?.addEventListener("click", exitCustomTemplate);

  // Import values from a previously filled PDF (matching field names).
  $("#importPdfInput")?.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const res = await fetch("/api/editor/inspect", { method: "POST", body: form });
      if (!res.ok) {
        let detail = `Server error (${res.status})`;
        try { detail = (await res.json()).detail || detail; } catch (_) {}
        throw new Error(detail);
      }
      const info = await res.json();
      const pdfValues = {};
      let pdfFieldCount = 0;
      for (const f of info.fields || []) {
        if (f.kind === "button") continue;
        const meaningful = f.kind === "checkbox" ? !!f.value : String(f.value ?? "").trim() !== "";
        if (!meaningful) continue; // don't blank out current entries with the PDF's empty fields
        pdfFieldCount++;
        pdfValues[f.name] = f.value;
      }
      const applied = applyValuesToCurrentForm(pdfValues);
      if (!applied) throw new Error("No matching field names were found in that PDF for this form.");
      const skipped = Math.max(0, pdfFieldCount - applied);
      setStatus("ok", `Imported ${applied} value(s) from "${file.name}"${skipped ? ` (${skipped} field(s) in that PDF are not in this form)` : ""}. Review them, then download.`);
      toast(`Imported ${applied} value(s) from PDF.`);
    } catch (err) {
      setStatus("error", `Could not import values from that PDF: ${err.message}`);
      toast("Could not import values from that PDF.", true);
    }
  });

  $("#importJsonInput").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (requireBuiltinTemplate("Load JSON")) return;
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
  checkEditorHandoff();
})();
