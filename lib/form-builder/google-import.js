// Reads a public Google Form page and turns it into a form the builder can hold.
// Google puts the whole form inside a FB_PUBLIC_LOAD_DATA_ script array on the
// page. That array is not a published API, so every read here is defensive: a
// missing or odd part leaves the rest of the form intact and adds a note.

import { createQuestion, defaultRules } from "@/lib/form-builder/schema";
import { normalizeRichText } from "@/lib/rich-text";

const MAX_HTML_BYTES = 4_000_000;
const MAX_ITEMS = 1000;
const MAX_SECTIONS = 60;
const MAX_QUESTIONS_PER_SECTION = 100;
const MAX_OPTIONS = 100;
const NEXT = -2;
const SUBMIT = -3;

function importError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function ref(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

// --- Link handling -----------------------------------------------------------

function normalizeFormUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw) throw importError("Paste a Google Form link.");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw importError("That link is not a Google Form link. Use a link from docs.google.com/forms or forms.gle.");
  }
  if (url.protocol !== "https:") {
    throw importError("That link is not a Google Form link. Use a link from docs.google.com/forms or forms.gle.");
  }
  if (url.hostname === "forms.gle") {
    if (!/^\/[A-Za-z0-9_-]{4,}\/?$/.test(url.pathname)) {
      throw importError("That link is not a Google Form link. Use a link from docs.google.com/forms or forms.gle.");
    }
    return url.href;
  }
  if (url.hostname === "docs.google.com" || url.hostname === "docs.googleusercontent.com") {
    const short = url.pathname.match(/^\/forms\/d\/([A-Za-z0-9_-]{10,})(?:\/|$)/);
    if (short) return `https://docs.google.com/forms/d/${short[1]}/viewform`;
    const long = url.pathname.match(/^\/forms\/d\/e\/([A-Za-z0-9_-]{10,})(?:\/|$)/);
    if (long) return `https://docs.google.com/forms/d/e/${long[1]}/viewform`;
  }
  throw importError("That link is not a Google Form link. Use a link from docs.google.com/forms or forms.gle.");
}

function fetchableUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (url.protocol !== "https:") return "";
  if (url.hostname === "forms.gle") return url.href;
  if (url.hostname === "docs.google.com" && url.pathname.startsWith("/forms/")) return url.href;
  return "";
}

async function fetchFormHtml(startUrl) {
  let current = startUrl;
  for (let hop = 0; hop < 4; hop += 1) {
    let response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        cache: "no-store",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
          Accept: "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw importError("Could not reach Google Forms. Try again.", 502);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) break;
      const next = fetchableUrl(new URL(location, current).href);
      if (!next) throw importError(accessMessage(), 422);
      current = next;
      continue;
    }

    if (response.status === 404 || response.status === 410) {
      throw importError("That Google Form did not open. Check the link.", 404);
    }
    if (!response.ok) {
      throw importError(accessMessage(), 422);
    }
    const html = await response.text();
    if (html.length > MAX_HTML_BYTES) {
      throw importError("That Google Form is too large to import.", 422);
    }
    return html;
  }
  throw importError(accessMessage(), 422);
}

function accessMessage() {
  return "Google did not show that form. Make sure anyone with the link can open it and that it is not limited to one organisation.";
}

export function extractLoadData(html) {
  const text = String(html ?? "");
  const marker = text.indexOf("FB_PUBLIC_LOAD_DATA_");
  if (marker === -1) return null;
  const start = text.indexOf("[", marker);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "[") depth += 1;
    if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// --- Text and rich text ------------------------------------------------------

function decodeEntities(value) {
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, code) => {
    if (code[0] === "#") {
      const number =
        code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (!Number.isFinite(number) || number < 1 || number > 0x10ffff) return match;
      return String.fromCodePoint(number);
    }
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    return named[code.toLowerCase()] ?? match;
  });
}

function plainText(value) {
  return decodeEntities(String(value ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

const SERIF_HINTS = ["georgia", "times", "serif", "playfair", "merriweather", "garamond", "cormorant", "palatino", "book"];
const MONO_HINTS = ["courier", "mono", "consolas", "menlo", "lucida console", "source code"];
const DISPLAY_HINTS = ["comic", "pacifico", "lobster", "parisienne", "patrick", "cursive", "hand", "brush", "script", "sacramento", "dancing"];

function fontIdFromFamily(family) {
  const lower = String(family ?? "").toLowerCase();
  if (!lower) return "";
  if (MONO_HINTS.some((hint) => lower.includes(hint))) return "mono";
  if (SERIF_HINTS.some((hint) => lower.includes(hint))) return "serif";
  if (DISPLAY_HINTS.some((hint) => lower.includes(hint))) return "display";
  return "";
}

function sizeIdFromValue(raw) {
  const match = String(raw ?? "").trim().toLowerCase().match(/^([\d.]+)\s*(pt|px|em|rem|%)?$/);
  if (!match) return "";
  const amount = Number(match[1]);
  const unit = match[2] || "pt";
  if (!Number.isFinite(amount)) return "";
  if (unit === "pt") return amount >= 16 ? "xl" : amount >= 13 ? "lg" : amount <= 10 ? "sm" : "";
  if (unit === "px") return amount >= 21 ? "xl" : amount >= 17 ? "lg" : amount <= 13 ? "sm" : "";
  return amount >= 1.3 ? "xl" : amount >= 1.1 ? "lg" : amount <= 0.85 ? "sm" : "";
}

function stylePatch(styleText) {
  const patch = {};
  for (const part of String(styleText ?? "").split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (!value) continue;
    if (key === "font-weight") {
      const weight = Number(value);
      if (value.toLowerCase() === "bold" || weight >= 600) patch.b = true;
    }
    if (key === "font-style" && value.toLowerCase() === "italic") patch.i = true;
    if (key === "text-decoration" || key === "text-decoration-line") {
      const lower = value.toLowerCase();
      if (lower.includes("underline")) patch.u = true;
      if (lower.includes("line-through")) patch.s = true;
    }
    if (key === "font-family") {
      const family = value.split(",")[0].replace(/['"]/g, "").trim();
      const id = fontIdFromFamily(family);
      if (id) patch.font = id;
    }
    if (key === "font-size") {
      const id = sizeIdFromValue(value);
      if (id) patch.size = id;
    }
  }
  return patch;
}

function attributeOf(token, name) {
  const match = token.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"|${name}\\s*=\\s*'([^']*)'`, "i"));
  return match ? decodeEntities(match[1] ?? match[2] ?? "") : "";
}

// Google keeps a formatted copy of every title and description as HTML. The
// builder's rich text holds the same basic marks, so they are copied run by run.
export function richTextFromHtml(html, fallback = "") {
  const source = typeof html === "string" && html.trim() ? html : String(fallback ?? "");
  if (!/<[a-z!/][^>]*>/i.test(source)) return normalizeRichText(decodeEntities(source));

  const blocks = [];
  let runs = [];
  let state = { b: false, i: false, u: false, s: false, font: "", size: "", link: "" };
  const stack = [];

  const breakBlock = () => {
    if (runs.length > 0) {
      blocks.push({ runs });
      runs = [];
    }
  };
  const pushText = (text) => {
    if (!text) return;
    const run = { text };
    if (state.b) run.b = true;
    if (state.i) run.i = true;
    if (state.u) run.u = true;
    if (state.s) run.s = true;
    if (state.font) run.font = state.font;
    if (state.size) run.size = state.size;
    if (state.link) run.link = state.link;
    const last = runs[runs.length - 1];
    if (
      last &&
      Boolean(last.b) === Boolean(run.b) &&
      Boolean(last.i) === Boolean(run.i) &&
      Boolean(last.u) === Boolean(run.u) &&
      Boolean(last.s) === Boolean(run.s) &&
      (last.font || "") === (run.font || "") &&
      (last.size || "") === (run.size || "") &&
      (last.link || "") === (run.link || "")
    ) {
      last.text += text;
      return;
    }
    runs.push(run);
  };
  const openState = (tag, patch) => {
    stack.push({ tag, state });
    state = { ...state, ...patch };
  };
  const closeState = (tag) => {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].tag === tag) {
        state = stack[index].state;
        stack.length = index;
        return;
      }
    }
  };

  const blockTags = new Set(["div", "p", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);
  const styleTags = new Set(["b", "strong", "i", "em", "u", "s", "strike", "del", "a", "span", "font", "sup", "sub", "code"]);

  const tokens = source.match(/<[^>]*>|[^<]+/g) || [];
  for (const token of tokens) {
    if (!token.startsWith("<")) {
      const text = decodeEntities(token).replace(/\r\n?/g, " ").replace(/\n/g, " ");
      pushText(text);
      continue;
    }
    const nameMatch = token.match(/^<\s*\/?\s*([a-zA-Z0-9]+)/);
    const tag = nameMatch ? nameMatch[1].toLowerCase() : "";
    if (!tag) continue;
    const closing = /^<\s*\//.test(token);
    if (tag === "br") {
      breakBlock();
      continue;
    }
    if (blockTags.has(tag)) {
      breakBlock();
      if (!closing && tag === "li") pushText("• ");
      continue;
    }
    if (!styleTags.has(tag)) continue;
    if (closing) {
      closeState(tag);
      continue;
    }
    if (tag === "b" || tag === "strong") openState(tag, { b: true });
    else if (tag === "i" || tag === "em") openState(tag, { i: true });
    else if (tag === "u") openState(tag, { u: true });
    else if (tag === "s" || tag === "strike" || tag === "del") openState(tag, { s: true });
    else if (tag === "a") {
      const href = attributeOf(token, "href");
      openState(tag, href ? { link: href } : {});
    } else if (tag === "span" || tag === "font") {
      const patch = stylePatch(token.match(/style\s*=\s*"([^"]*)"/i)?.[1] || "");
      openState(tag, patch);
    } else {
      openState(tag, {});
    }
  }
  breakBlock();
  return normalizeRichText(blocks);
}

// --- Theme -------------------------------------------------------------------

function rgbToHex(value) {
  if (!Array.isArray(value) || value.length < 3) return "";
  const channels = value.slice(0, 3).map((entry) => Number(entry));
  if (channels.some((entry) => !Number.isFinite(entry))) return "";
  return `#${channels
    .map((entry) => Math.min(Math.max(Math.round(entry), 0), 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

function cleanFont(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[^A-Za-z0-9 \-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : "";
}

function parseTheme(data) {
  const holder = data?.[1]?.[4];
  const block = Array.isArray(holder) ? holder[5] : null;
  if (!Array.isArray(block)) return null;
  const theme = {};

  const header = rgbToHex(block[3]);
  const background = rgbToHex(block[4]);
  if (header) theme.headerColor = header;
  if (background) theme.backgroundColor = background;

  if (!header && !background && Array.isArray(block[2]) && Array.isArray(block[2][0])) {
    const palette = block[2].map(rgbToHex).filter(Boolean);
    if (palette[0]) theme.headerColor = palette[0];
    if (palette[1]) theme.backgroundColor = palette[1];
  }

  const fonts = Array.isArray(block[6]) ? block[6] : [];
  const family = (entry) => cleanFont(Array.isArray(entry) ? entry[0] : "");
  const titleFont = family(fonts[0]);
  const bodyFont = family(fonts[1]) || family(fonts[2]) || family(fonts[0]);
  if (titleFont) theme.titleFont = titleFont;
  if (bodyFont) theme.bodyFont = bodyFont;

  return Object.keys(theme).length > 0 ? theme : null;
}

// --- Questions ---------------------------------------------------------------

function freshRules(typeId) {
  // Google has no default length or count limits, so the builder defaults for
  // those are cleared here and only real Google rules are applied.
  return {
    ...defaultRules(typeId),
    minChars: null,
    maxChars: null,
    min: null,
    max: null,
    minSelections: null,
    maxSelections: null,
  };
}

function blankQuestion(typeId, title, description, required) {
  const question = createQuestion(typeId);
  question.id = ref("q");
  question.title = title;
  question.description = description;
  question.required = required;
  question.rules = freshRules(typeId);
  question.options = [];
  question.rows = [];
  question.scale = typeId === "linear_scale" ? { min: 1, max: 5, minLabel: "", maxLabel: "" } : null;
  question.logic = null;
  return question;
}

function titleOf(item) {
  return (plainText(item?.[1]) || "Untitled question").slice(0, 400);
}

function descriptionOf(item) {
  const html = Array.isArray(item?.[12]) ? item[12][1] : "";
  return richTextFromHtml(html, item?.[2] || "");
}

function numberArg(args, index = 0) {
  if (!Array.isArray(args) || args[index] === undefined || args[index] === null) return null;
  const value = Number(args[index]);
  return Number.isFinite(value) ? value : null;
}

// Google keeps the custom error text as the fourth item of a validator entry.
function customErrorOf(validator) {
  const raw = Array.isArray(validator) ? validator[3] : null;
  return typeof raw === "string" ? raw.trim().slice(0, 500) : "";
}

// The builder has one error message per question, so the first custom message
// from an applied rule is kept and any later different one is noted.
function rememberError(question, validator, notes) {
  const message = customErrorOf(validator);
  if (!message) return;
  if (question.rules.errorMessage && question.rules.errorMessage !== message) {
    notes.add("multipleErrors");
    return;
  }
  question.rules.errorMessage = message;
}

function eachValidator(raw, fn) {
  if (!Array.isArray(raw) || raw.length === 0) return;
  if (Array.isArray(raw[0])) {
    for (const entry of raw) {
      if (Array.isArray(entry)) fn(entry);
    }
    return;
  }
  fn(raw);
}

function applyTextRule(question, validatorList, notes) {
  eachValidator(validatorList, (validator) => applyOneTextRule(question, validator, notes));
}

function applyOneTextRule(question, validator, notes) {
  const [kind, subtype, args] = validator;
  const first = numberArg(args, 0);

  if (kind === 2) {
    if (subtype === 102 && question.type === "short_answer") question.type = "email";
    else if (subtype === 103 && question.type === "short_answer") question.type = "url";
    else if (subtype === 100 || subtype === 101) notes.add("textContains");
    return;
  }

  if (kind === 1) {
    question.type = "number";
    question.options = [];
    let applied = false;
    if (subtype === 1 && first !== null) {
      question.rules.min = first;
      applied = true;
    } else if (subtype === 2 && first !== null) {
      question.rules.min = first;
      applied = true;
    } else if (subtype === 3 && first !== null) {
      question.rules.max = first;
      applied = true;
    } else if (subtype === 4 && first !== null) {
      question.rules.max = first;
      applied = true;
    } else if (subtype === 5 && first !== null) {
      question.rules.min = first;
      question.rules.max = first;
      applied = true;
    } else if (subtype === 7) {
      const second = numberArg(args, 1);
      if (first !== null && second !== null) {
        question.rules.min = Math.min(first, second);
        question.rules.max = Math.max(first, second);
        applied = true;
      }
    } else if (subtype === 6 || subtype === 8) notes.add("numberRange");
    else if (subtype === 10) notes.add("wholeNumber");
    if (applied) rememberError(question, validator, notes);
    return;
  }

  if (kind === 6) {
    if (subtype === 203 && first !== null) {
      question.rules.minChars = Math.max(0, Math.round(first));
      rememberError(question, validator, notes);
    } else if (subtype === 202 && first !== null) {
      question.rules.maxChars = Math.max(0, Math.round(first));
      rememberError(question, validator, notes);
    }
    return;
  }

  if (kind === 4) notes.add("patternRule");
}

function applyCheckboxRule(question, validatorList, notes) {
  eachValidator(validatorList, (validator) => {
    const [kind, subtype, args] = validator;
    if (kind !== 7) {
      notes.add("patternRule");
      return;
    }
    const count = numberArg(args, 0);
    if (count === null) return;
    const limit = Math.min(Math.max(Math.round(count), 0), 50);
    if (subtype === 200) {
      question.rules.minSelections = limit;
      rememberError(question, validator, notes);
    } else if (subtype === 201) {
      question.rules.maxSelections = limit;
      rememberError(question, validator, notes);
    } else if (subtype === 204) {
      question.rules.minSelections = limit;
      question.rules.maxSelections = limit;
      rememberError(question, validator, notes);
    }
  });
}

function readChoiceOptions(entry) {
  const rawList = Array.isArray(entry?.[1]) ? entry[1] : [];
  const options = [];
  const actions = new Map();
  const seen = new Set();
  let other = false;

  for (const raw of rawList.slice(0, MAX_OPTIONS + 5)) {
    if (!Array.isArray(raw)) continue;
    const isOther = raw[4] === 1;
    const action = typeof raw[2] === "number" ? raw[2] : null;
    if (isOther) {
      other = true;
      if (action !== null) actions.set("Other", action);
      continue;
    }
    const label = String(raw[0] ?? "").trim().slice(0, 200);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    options.push({ id: ref("opt"), label });
    if (action !== null) actions.set(label, action);
  }
  if (options.length === 0) options.push({ id: ref("opt"), label: "Option 1" });
  return { options, actions, other };
}

function parseQuestion(item, notes) {
  const code = item[3];
  const entries = Array.isArray(item[4]) ? item[4] : [];
  const entry = entries[0];
  const title = titleOf(item);
  const description = descriptionOf(item);
  const required = Boolean(entry?.[2]);

  if (code === 0 || code === 1) {
    const question = blankQuestion(code === 0 ? "short_answer" : "paragraph", title, description, required);
    applyTextRule(question, entry?.[4], notes);
    return { question };
  }

  if (code === 2 || code === 3 || code === 4) {
    const typeId = code === 2 ? "multiple_choice" : code === 3 ? "dropdown" : "checkboxes";
    const question = blankQuestion(typeId, title, description, required);
    const parsed = readChoiceOptions(entry);
    question.options = parsed.options;
    if (parsed.other) {
      if (!question.options.some((option) => option.label === "Other")) {
        question.options.push({ id: ref("opt"), label: "Other" });
      }
      notes.add("otherOption");
    }
    if (code === 4) applyCheckboxRule(question, entry?.[4], notes);
    const branch = parsed.actions.size > 0 ? { questionId: question.id, actions: parsed.actions } : null;
    return { question, branch };
  }

  if (code === 5) {
    const question = blankQuestion("linear_scale", title, description, required);
    const steps = Array.isArray(entry?.[1])
      ? entry[1].map((raw) => Number(Array.isArray(raw) ? raw[0] : raw)).filter(Number.isFinite)
      : [];
    const low = Array.isArray(entry?.[3]) ? String(entry[3][0] ?? "").slice(0, 120) : "";
    const high = Array.isArray(entry?.[3]) ? String(entry[3][1] ?? "").slice(0, 120) : "";
    let min = steps.length ? Math.round(Math.min(...steps)) : 1;
    let max = steps.length ? Math.round(Math.max(...steps)) : 5;
    if (max <= min) max = min + 1;
    if (max - min > 10) max = min + 10;
    question.scale = { min, max, minLabel: low, maxLabel: high };
    return { question };
  }

  if (code === 7) {
    const question = blankQuestion("matrix", title, description, Boolean(entries[0]?.[2]));
    const columns = [];
    const rows = [];
    entries.slice(0, 50).forEach((rowEntry, index) => {
      const rowLabel = (plainText(rowEntry?.[3]?.[0]) || `Row ${index + 1}`).slice(0, 200);
      rows.push({ id: ref("row"), label: rowLabel });
      if (index === 0 && Array.isArray(rowEntry?.[1])) {
        for (const column of rowEntry[1].slice(0, MAX_OPTIONS)) {
          const label = (plainText(column?.[0]) || "").slice(0, 200);
          if (label && !columns.some((existing) => existing.label === label)) {
            columns.push({ id: ref("opt"), label });
          }
        }
      }
    });
    question.options = columns.length > 0 ? columns : [{ id: ref("opt"), label: "Column 1" }];
    question.rows = rows.length > 0 ? rows : [{ id: ref("row"), label: "Row 1" }];
    if (entries.some((rowEntry) => Array.isArray(rowEntry?.[11]) && rowEntry[11][0] === 1)) {
      notes.add("checkboxGrid");
    }
    return { question };
  }

  if (code === 18) {
    const question = blankQuestion("rating", title, description, required);
    const steps = Array.isArray(entry?.[1]) ? entry[1].length : 5;
    question.rules.ratingMax = Math.min(Math.max(Math.round(steps), 3), 10);
    return { question };
  }

  if (code === 9) {
    const question = blankQuestion("date", title, description, required);
    if (Array.isArray(entry?.[7])) {
      if (entry[7][0]) notes.add("dateTime");
      if (entry[7][1] === 0) notes.add("dateNoYear");
    }
    return { question };
  }

  if (code === 10) {
    const question = blankQuestion("time", title, description, required);
    if (Array.isArray(entry?.[6]) && entry[6][0]) notes.add("duration");
    return { question };
  }

  if (code === 13) {
    const question = blankQuestion("file_upload", title, description, required);
    question.rules.accept = ["any"];
    return { question };
  }

  return null;
}

// --- Section jumps -----------------------------------------------------------

function normalizeTerm(term) {
  const grouped = new Map();
  for (const atom of term) {
    const current = grouped.get(atom.questionId) || { is: null, not: null };
    if (atom.operator === "is") {
      const values = new Set(atom.values);
      current.is = current.is === null ? values : new Set([...current.is].filter((value) => values.has(value)));
    } else if (atom.operator === "is_not") {
      const values = new Set(atom.values);
      current.not = current.not === null ? values : new Set([...current.not, ...values]);
    }
    grouped.set(atom.questionId, current);
  }
  const atoms = [];
  for (const [questionId, group] of grouped) {
    let kept = group.is ? [...group.is] : null;
    if (kept && group.not) kept = kept.filter((value) => !group.not.has(value));
    if (kept) {
      if (kept.length === 0) return null;
      atoms.push({ questionId, operator: "is", values: kept });
    } else if (group.not && group.not.size > 0) {
      atoms.push({ questionId, operator: "is_not", values: [...group.not] });
    }
  }
  return atoms;
}

function termKey(term) {
  return term
    .map((atom) => `${atom.questionId}|${atom.operator}|${[...atom.values].sort().join("\u0001")}`)
    .sort()
    .join("||");
}

function conditionFromReach(terms, notes) {
  const normalized = [];
  const seen = new Set();
  for (const term of terms) {
    const atoms = normalizeTerm(term);
    if (!atoms) continue;
    if (atoms.length === 0) return null;
    const key = termKey(atoms);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(atoms);
  }
  if (normalized.length === 0) return undefined;
  if (normalized.length === 1 && normalized[0].length === 1) {
    const [atom] = normalized[0];
    return { questionId: atom.questionId, operator: atom.operator, values: atom.values };
  }
  if (normalized.every((atoms) => atoms.length === 1)) {
    const questionIds = new Set(normalized.map((atoms) => atoms[0].questionId));
    if (questionIds.size === 1) {
      const [questionId] = questionIds;
      const isValues = new Set();
      let notValues = null;
      let hasIs = false;
      let hasNot = false;
      for (const [atom] of normalized) {
        if (atom.operator === "is") {
          hasIs = true;
          atom.values.forEach((value) => isValues.add(value));
        } else if (atom.operator === "is_not") {
          hasNot = true;
          const values = new Set(atom.values);
          notValues =
            notValues === null
              ? new Set(values)
              : new Set([...notValues].filter((value) => values.has(value)));
        }
      }
      if (hasIs && !hasNot) {
        return { questionId, operator: "is", values: [...isValues] };
      }
      if (!hasIs && hasNot && notValues) {
        return { questionId, operator: "is_not", values: [...notValues] };
      }
      if (hasIs && hasNot && notValues) {
        const remaining = [...notValues].filter((value) => !isValues.has(value));
        if (remaining.length === 0) return null;
        return { questionId, operator: "is_not", values: remaining };
      }
    }
  }
  // A section that needs two different answers cannot be shown with the single
  // condition the builder edits. Keep the condition they all share, if any.
  const shared = normalized[0].find((atom) =>
    normalized.every((atoms) =>
      atoms.some(
        (other) =>
          other.questionId === atom.questionId &&
          other.operator === atom.operator &&
          termKey([other]) === termKey([atom])
      )
    )
  );
  notes.add("nestedBranch");
  return shared ? { questionId: shared.questionId, operator: shared.operator, values: shared.values } : null;
}

function buildSectionLogic(pages, branchByPage, headerToPage, notes) {
  const count = pages.length;
  const reach = Array.from({ length: count + 1 }, () => []);
  reach[0].push([]);

  const resolve = (action, pageIndex) => {
    if (action === SUBMIT) return count;
    if (action === NEXT || action === undefined || action === null) return pageIndex + 1;
    if (action === -1) {
      notes.add("loops");
      return 0;
    }
    if (typeof action === "number" && headerToPage.has(action)) {
      const target = headerToPage.get(action);
      if (target <= pageIndex) {
        notes.add("loops");
        return pageIndex + 1;
      }
      return target;
    }
    notes.add("unknownJump");
    return pageIndex + 1;
  };

  for (let index = 0; index < count; index += 1) {
    if (reach[index].length === 0) continue;
    const branch = branchByPage.get(index);
    const after = index === count - 1 ? SUBMIT : pages[index].afterAction;
    const defaultTarget = resolve(after, index);
    if (!branch) {
      if (defaultTarget >= 0 && defaultTarget <= count) {
        for (const term of reach[index]) reach[defaultTarget].push(term);
      }
      continue;
    }
    const mapped = [];
    for (const [value, action] of branch.actions.entries()) {
      mapped.push(value);
      const target = resolve(action, index);
      if (target >= 0 && target <= count) {
        for (const term of reach[index]) {
          reach[target].push([...term, { questionId: branch.questionId, operator: "is", values: [value] }]);
        }
      }
    }
    if (defaultTarget >= 0 && defaultTarget <= count) {
      const atom =
        mapped.length > 0
          ? { questionId: branch.questionId, operator: "is_not", values: mapped }
          : null;
      for (const term of reach[index]) {
        reach[defaultTarget].push(atom ? [...term, atom] : term);
      }
    }
  }

  return pages.map((page, index) => {
    if (index === 0) return null;
    return conditionFromReach(reach[index], notes);
  });
}

// --- Form assembly -----------------------------------------------------------

function skippedMessage(count, singular, plural, tail) {
  if (count <= 0) return "";
  return `${count} ${count === 1 ? singular : plural} ${tail}`;
}

function warningsFrom(notes, counts) {
  const messages = [];
  const add = (message) => {
    if (message && !messages.includes(message)) messages.push(message);
  };
  add(skippedMessage(counts.titleBlocks, "title and description block was", "title and description blocks were", "left out, because the builder has no standalone heading item."));
  add(skippedMessage(counts.media, "image or video was", "images or videos were", "left out, because the builder cannot hold them."));
  if (counts.sectionsLeft > 0) add(`${counts.sectionsLeft} ${counts.sectionsLeft === 1 ? "section was" : "sections were"} left out because the form is longer than the builder allows.`);
  if (counts.questionsLeft > 0) add(`${counts.questionsLeft} ${counts.questionsLeft === 1 ? "question was" : "questions were"} left out because the form is longer than the builder allows.`);
  if (counts.unreachable > 0) add(`${counts.unreachable} ${counts.unreachable === 1 ? "section" : "sections"} could not be reached by any answer and ${counts.unreachable === 1 ? "was" : "were"} left out.`);
  if (notes.has("otherOption")) add("Choices marked Other became a plain choice called Other, without a text box.");
  if (notes.has("checkboxGrid")) add("Grids with checkboxes became grids with one answer per row.");
  if (notes.has("dateTime")) add("Date answers that also asked for a time were imported as a date only.");
  if (notes.has("dateNoYear")) add("Date answers without a year were imported as a full date.");
  if (notes.has("duration")) add("Time answers entered as a duration were imported as a time of day.");
  if (notes.has("textContains")) add("Text rules that look for certain words were left out, because the builder has no rule for them.");
  if (notes.has("numberRange")) add("Number rules other than a lowest and highest value were left out.");
  if (notes.has("wholeNumber")) add("Whole-number rules were left out, because the number question takes decimals.");
  if (notes.has("patternRule")) add("Text pattern rules were left out, because the builder has no pattern rule.");
  if (notes.has("multipleErrors")) add("A question had more than one custom error message. Only the first one was kept.");
  if (notes.has("loops") || notes.has("unknownJump")) add("Section jumps that loop back or point nowhere were changed to move forward one section.");
  if (notes.has("nestedBranch")) add("Some sections depend on more than one answer to show. Check those section rules after import.");
  if (notes.has("multiBranch")) add("A section had more than one question with section jumps. Only the last one was copied.");
  return messages;
}

export function parseGoogleFormHtml(html, { name = "" } = {}) {
  const data = extractLoadData(html);
  if (!data || !Array.isArray(data[1]) || !Array.isArray(data[1][1])) {
    throw importError(accessMessage(), 422);
  }
  const items = Array.isArray(data[1][1]) ? data[1][1] : [];
  const notes = new Set();
  const counts = { titleBlocks: 0, media: 0, sectionsLeft: 0, questionsLeft: 0, unreachable: 0 };
  const pages = [{ title: "", description: [], questions: [], headerId: null, afterAction: NEXT }];
  const branchByPage = new Map();

  for (const item of items.slice(0, MAX_ITEMS)) {
    if (!Array.isArray(item)) continue;
    const code = item[3];

    if (code === 8) {
      if (pages.length >= MAX_SECTIONS) {
        counts.sectionsLeft += 1;
        continue;
      }
      const title = plainText(item[1]).slice(0, 400);
      const htmlDescription = Array.isArray(item[12]) ? item[12][1] : "";
      pages.push({
        title,
        description: richTextFromHtml(htmlDescription, item[2] || ""),
        questions: [],
        headerId: item[0] ?? null,
        afterAction: NEXT,
        rawAfter: item[5] ?? NEXT,
      });
      continue;
    }

    if (code === 6) {
      counts.titleBlocks += 1;
      continue;
    }
    if (code === 11 || code === 12) {
      counts.media += 1;
      continue;
    }

    const page = pages[pages.length - 1];
    if (page.questions.length >= MAX_QUESTIONS_PER_SECTION) {
      counts.questionsLeft += 1;
      continue;
    }
    const parsed = parseQuestion(item, notes);
    if (!parsed) continue;
    if (parsed.branch) {
      if (branchByPage.has(pages.length - 1)) notes.add("multiBranch");
      branchByPage.set(pages.length - 1, parsed.branch);
    }
    page.questions.push(parsed.question);
  }

  // A page break stores the jump taken after the section before it.
  for (let index = 0; index < pages.length - 1; index += 1) {
    pages[index].afterAction = pages[index + 1].rawAfter ?? NEXT;
  }
  pages[pages.length - 1].afterAction = SUBMIT;

  // A form can start with a section header. Its empty first page would show as
  // a blank step here, so it is dropped and the header page becomes the start.
  if (pages.length > 1 && pages[0].questions.length === 0) {
    pages.shift();
    const shifted = new Map();
    for (const [index, branch] of branchByPage.entries()) {
      if (index > 0) shifted.set(index - 1, branch);
    }
    branchByPage.clear();
    for (const [index, branch] of shifted.entries()) branchByPage.set(index, branch);
  }

  const headerToPage = new Map();
  pages.forEach((page, index) => {
    if (index > 0 && page.headerId !== null) headerToPage.set(page.headerId, index);
  });

  const logic = buildSectionLogic(pages, branchByPage, headerToPage, notes);
  const kept = [];
  pages.forEach((page, index) => {
    if (index > 0 && logic[index] === undefined) {
      counts.unreachable += 1;
      return;
    }
    kept.push({ page, logic: logic[index] ?? null });
  });

  const sections = kept.map(({ page, logic: sectionLogic }) => ({
    id: ref("sec"),
    title: page.title,
    description: page.description,
    questions: page.questions.slice(0, MAX_QUESTIONS_PER_SECTION),
    logic: sectionLogic,
  }));

  const questionTotal = sections.reduce((total, section) => total + section.questions.length, 0);
  if (sections.length === 0 || questionTotal === 0) {
    throw importError("That Google Form has no questions to import.", 422);
  }

  const description = richTextFromHtml(null, data[1][0] || "");
  const confirmation = Array.isArray(data[1][2]) && typeof data[1][2][0] === "string" ? data[1][2][0].trim() : "";
  const googleTitle = plainText(data[1][8] || data[3] || "").slice(0, 400);
  const theme = parseTheme(data);

  const settings = { cooldownHours: 0 };
  if (theme) settings.theme = theme;

  const form = {
    title: String(name || googleTitle || "Imported form").slice(0, 400),
    description,
    submitLabel: "Submit",
    successMessage: (confirmation || "Thanks, your response has been recorded.").slice(0, 300),
    settings,
    published: false,
    sections,
  };

  return { form, warnings: warningsFrom(notes, counts), googleTitle };
}

export async function importFromGoogleForms(inputUrl, name) {
  const url = normalizeFormUrl(inputUrl);
  const html = await fetchFormHtml(url);
  return parseGoogleFormHtml(html, { name });
}
