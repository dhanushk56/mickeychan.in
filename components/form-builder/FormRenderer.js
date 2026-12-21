"use client";

import { useEffect, useRef, useState } from "react";
import {
  MAX_UPLOAD_BYTES,
  acceptAttribute,
  formTheme,
  questionHint,
  questionIsVisible,
  questionRules,
  sectionIsVisible,
  typeMeta,
  validateSection,
  visibleQuestions,
  visibleSections,
} from "@/lib/form-builder/schema";
import RichText from "@/components/RichText";

function Hint({ question }) {
  const hint = questionHint(question);
  if (!hint) return null;
  return <p className="faint text-xs mt-1">{hint}</p>;
}

function CharacterCount({ value, max }) {
  if (!max) return null;
  const used = [...String(value || "")].length;
  return (
    <p className={`faint text-xs mt-1 ${used > max ? "text-[var(--danger)]" : ""}`}>
      {used} / {max}
    </p>
  );
}

function toggled(list, label) {
  const array = Array.isArray(list) ? list : [];
  return array.includes(label) ? array.filter((entry) => entry !== label) : [...array, label];
}

function pickedLabels(value) {
  if (Array.isArray(value)) {
    return value.filter((entry) => typeof entry === "string" && entry.trim());
  }
  return typeof value === "string" && value.trim() ? [value] : [];
}

// Labels already used by an earlier no-repeat question stay out of the options
// here, so the same answer can't be picked for more than one question.
function takenLabels(question, visibleAll, responses) {
  if (!question?.noRepeat || typeMeta(question.type).kind !== "choice") return null;
  const index = visibleAll.findIndex((entry) => entry.id === question.id);
  if (index <= 0) return null;
  const taken = new Set();
  for (const other of visibleAll.slice(0, index)) {
    if (other.id === question.id) continue;
    if (!other.noRepeat || typeMeta(other.type).kind !== "choice") continue;
    for (const label of pickedLabels(responses[other.id])) {
      taken.add(label.trim().toLowerCase());
    }
  }
  return taken.size > 0 ? taken : null;
}

function RankingField({ question, value, onChange }) {
  const labels = question.options.map((option) => option.label);
  const key = labels.join("\u0000");
  const complete = Array.isArray(value) && value.length === labels.length;
  const order = complete ? value : labels;

  // A ranking answer is the full list, so the untouched order counts as an answer.
  useEffect(() => {
    if (!complete) onChange(question.id, labels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(question.id, next);
  }

  return (
    <ol className="rank-list">
      {order.map((label, index) => (
        <li key={label} className="rank-row glass-inset">
          <span className="rank-number" aria-hidden="true">
            {index + 1}
          </span>
          <span className="flex-1 text-sm">{label}</span>
          <button
            type="button"
            className="icon-button"
            onClick={() => move(index, -1)}
            disabled={index === 0}
            aria-label={`Move ${label} up`}
          >
            ↑
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => move(index, 1)}
            disabled={index === order.length - 1}
            aria-label={`Move ${label} down`}
          >
            ↓
          </button>
        </li>
      ))}
    </ol>
  );
}

function MatrixField({ question, value, onChange }) {
  const columns = question.options.map((option) => option.label);
  const rows = (question.rows || []).map((row) => row.label);
  const answers = value && typeof value === "object" ? value : {};
  const pick = (row, column) => onChange(question.id, { ...answers, [row]: column });

  return (
    <div className="matrix-wrap">
      <table className="matrix-grid">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Row</span>
            </th>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row}>
              <th scope="row">{row}</th>
              {columns.map((column) => (
                <td key={column}>
                  <input
                    type="radio"
                    className="checkbox"
                    name={`${question.id}-${row}`}
                    checked={answers[row] === column}
                    onChange={() => pick(row, column)}
                    aria-label={`${row}: ${column}`}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SignatureField({ question, value, onChange }) {
  const canvasRef = useRef(null);
  const strokes = useRef([]);
  const drawing = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  function pointOf(event) {
    const rect = canvasRef.current.getBoundingClientRect();
    return [
      Math.round(((event.clientX - rect.left) / rect.width) * 600),
      Math.round(((event.clientY - rect.top) / rect.height) * 200),
    ];
  }

  function segment(from, to) {
    const context = canvasRef.current.getContext("2d");
    context.beginPath();
    context.moveTo(from[0], from[1]);
    context.lineTo(to[0], to[1]);
    context.strokeStyle = "#f4f0ff";
    context.lineWidth = 2.2;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.stroke();
  }

  function start(event) {
    event.preventDefault();
    canvasRef.current.setPointerCapture(event.pointerId);
    drawing.current = true;
    const point = pointOf(event);
    strokes.current.push([point]);
    segment(point, [point[0] + 0.1, point[1] + 0.1]);
  }

  function move(event) {
    if (!drawing.current) return;
    const stroke = strokes.current[strokes.current.length - 1];
    const point = pointOf(event);
    const last = stroke[stroke.length - 1];
    stroke.push(point);
    segment(last, point);
  }

  function finish() {
    if (!drawing.current) return;
    drawing.current = false;
    const path = strokes.current
      .map((stroke) => stroke.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" "))
      .join(" ");
    onChange(question.id, path.length >= 12 ? { kind: "signature", path } : "");
  }

  function clear() {
    strokes.current = [];
    const canvas = canvasRef.current;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    onChange(question.id, "");
  }

  return (
    <div className="grid gap-2">
      <canvas
        ref={canvasRef}
        width={600}
        height={200}
        className="signature-pad"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerLeave={finish}
        onPointerCancel={finish}
        aria-label="Signature pad"
      />
      <div className="flex items-center justify-between gap-3">
        <p className="faint text-xs">{value?.path ? "Signature captured." : "Sign above."}</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={clear}>
          Clear
        </button>
      </div>
    </div>
  );
}

function FileField({ question, value, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const upload = value && typeof value === "object" && value.kind === "upload" ? value : null;
  const link = typeof value === "string" ? value : "";

  async function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`Keep files under ${Math.round(MAX_UPLOAD_BYTES / 1024)} KB.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/form-builder/uploads", { method: "POST", body });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not upload that file.");
      onChange(question.id, {
        kind: "upload",
        id: result.id,
        name: result.name,
        size: result.size,
        type: result.type,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2">
      {upload ? (
        <div className="glass-inset flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="min-w-0 break-all">{upload.name}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onChange(question.id, "")}
          >
            Remove
          </button>
        </div>
      ) : (
        <label className="btn btn-secondary btn-sm self-start">
          {busy ? "Uploading…" : "Choose a file"}
          <input
            type="file"
            className="sr-only"
            accept={acceptAttribute(question)}
            onChange={pick}
            disabled={busy}
          />
        </label>
      )}
      <input
        type="url"
        className="input"
        placeholder="Or paste a link (Drive, Dropbox, WeTransfer)"
        value={link}
        onChange={(event) => onChange(question.id, event.target.value)}
      />
      {error && (
        <p className="text-xs" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}
    </div>
  );
}

function QuestionField({ question, value, onChange, error, blocked }) {
  const setValue = (next) => onChange(question.id, next);
  const meta = typeMeta(question.type);
  const rules = questionRules(question);
  const scale = question.scale || { min: 1, max: 5 };
  const isBlocked = (label) => Boolean(blocked && blocked.has(String(label).trim().toLowerCase()));

  return (
    <div className="glass-card p-5">
      <p className="font-display font-bold">
        {question.title || "Untitled question"}
        {question.required && <span style={{ color: "var(--accent)" }}> *</span>}
      </p>
      <RichText value={question.description} className="muted text-sm mt-1" />

      <div className="mt-3">
        {meta.kind === "text" && question.type === "short_answer" && (
          <>
            <input
              className="input"
              value={value || ""}
              maxLength={rules.maxChars ? rules.maxChars + 50 : undefined}
              onChange={(event) => setValue(event.target.value)}
            />
            <CharacterCount value={value} max={rules.maxChars} />
          </>
        )}

        {meta.kind === "text" && question.type === "paragraph" && (
          <>
            <textarea
              className="textarea"
              rows={5}
              value={value || ""}
              onChange={(event) => setValue(event.target.value)}
            />
            <CharacterCount value={value} max={rules.maxChars} />
          </>
        )}

        {meta.kind === "email" && (
          <input
            type="email"
            className="input"
            autoComplete="email"
            value={value || ""}
            onChange={(event) => setValue(event.target.value)}
          />
        )}

        {meta.kind === "url" && (
          <input
            type="url"
            className="input"
            placeholder="https://"
            value={value || ""}
            onChange={(event) => setValue(event.target.value)}
          />
        )}

        {meta.kind === "phone" && (
          <input
            type="tel"
            className="input"
            autoComplete="tel"
            value={value || ""}
            onChange={(event) => setValue(event.target.value)}
          />
        )}

        {meta.kind === "number" && (
          <input
            type="number"
            className="input"
            value={value === undefined || value === null ? "" : value}
            onChange={(event) =>
              setValue(event.target.value === "" ? "" : Number(event.target.value))
            }
          />
        )}

        {question.type === "multiple_choice" && (
          <div className="grid gap-2">
            {question.options.map((option) => {
              const off = isBlocked(option.label);
              return (
                <label
                  key={option.id}
                  className={`flex items-center gap-3 text-sm ${off ? "opacity-50" : ""}`}
                >
                  <input
                    type="radio"
                    className="checkbox"
                    name={question.id}
                    checked={value === option.label}
                    disabled={off}
                    onChange={() => setValue(option.label)}
                  />
                  {option.label}
                  {off && <span className="faint text-xs">Already picked</span>}
                </label>
              );
            })}
          </div>
        )}

        {(question.type === "checkboxes" || question.type === "multi_select") && (
          <div className="grid gap-2">
            {question.options.map((option) => {
              const checked = Array.isArray(value) && value.includes(option.label);
              const off = isBlocked(option.label);
              return (
                <label
                  key={option.id}
                  className={`flex items-center gap-3 text-sm ${off && !checked ? "opacity-50" : ""}`}
                >
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={checked}
                    disabled={off && !checked}
                    onChange={() => setValue(toggled(value, option.label))}
                  />
                  {option.label}
                  {off && !checked && <span className="faint text-xs">Already picked</span>}
                </label>
              );
            })}
          </div>
        )}

        {question.type === "dropdown" && (
          <select
            className="select"
            value={value || ""}
            onChange={(event) => setValue(event.target.value)}
          >
            <option value="">Choose…</option>
            {question.options.map((option) => {
              const off = isBlocked(option.label);
              return (
                <option key={option.id} value={option.label} disabled={off}>
                  {option.label}
                  {off ? " (already picked)" : ""}
                </option>
              );
            })}
          </select>
        )}

        {meta.kind === "scale" && (
          <div>
            <div className="flex flex-wrap items-center gap-2">
              {Array.from({ length: Math.max(0, scale.max - scale.min + 1) }, (_, i) => scale.min + i).map(
                (n) => (
                  <label
                    key={n}
                    className="glass-inset flex min-w-[2.75rem] flex-col items-center gap-1 px-3 py-2 text-xs muted"
                    style={
                      value === n
                        ? { borderColor: "var(--primary)", color: "var(--primary)" }
                        : undefined
                    }
                  >
                    <input
                      type="radio"
                      className="checkbox"
                      name={question.id}
                      checked={value === n}
                      onChange={() => setValue(n)}
                    />
                    {n}
                  </label>
                )
              )}
            </div>
            {(scale.minLabel || scale.maxLabel) && (
              <div className="flex justify-between text-xs faint mt-2">
                <span>{scale.minLabel}</span>
                <span>{scale.maxLabel}</span>
              </div>
            )}
          </div>
        )}

        {meta.kind === "rating" && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Rating">
            {Array.from({ length: rules.ratingMax }, (_, i) => i + 1).map((n) => {
              const active = Number(value) >= n;
              return (
                <button
                  key={n}
                  type="button"
                  className="rating-star"
                  data-active={active}
                  aria-pressed={Number(value) === n}
                  aria-label={`${n} of ${rules.ratingMax}`}
                  onClick={() => setValue(n)}
                >
                  ★
                </button>
              );
            })}
          </div>
        )}

        {meta.kind === "date" && (
          <input
            type="date"
            className="input"
            min={rules.minDate || undefined}
            max={rules.maxDate || undefined}
            value={value || ""}
            onChange={(event) => setValue(event.target.value)}
          />
        )}

        {meta.kind === "time" && (
          <input
            type="time"
            className="input"
            value={value || ""}
            onChange={(event) => setValue(event.target.value)}
          />
        )}

        {meta.kind === "ranking" && (
          <RankingField question={question} value={value} onChange={onChange} />
        )}

        {meta.kind === "matrix" && (
          <MatrixField question={question} value={value} onChange={onChange} />
        )}

        {meta.kind === "signature" && (
          <SignatureField question={question} value={value} onChange={onChange} />
        )}

        {meta.kind === "file" && (
          <FileField question={question} value={value} onChange={onChange} />
        )}
      </div>

      <Hint question={question} />

      {error && (
        <p className="text-xs mt-2" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}
    </div>
  );
}

function hexChannels(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
  if (!match) return null;
  return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
}

function isLightColor(hex) {
  const channels = hexChannels(hex);
  if (!channels) return false;
  const [red, green, blue] = channels;
  return (red * 299 + green * 587 + blue * 114) / 1000 >= 150;
}

function inkFor(hex) {
  return isLightColor(hex) ? "#1f1d24" : "#f4f0ff";
}

function inkAlpha(hex, alpha) {
  const channels = hexChannels(hex);
  if (!channels) return hex;
  return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`;
}

// A light imported colour needs dark text and softer glass, so the same form
// variables are switched for this subtree only. The rest of the site stays dark.
const LIGHT_SURFACE = {
  "--text": "#1f1d24",
  "--text-muted": "rgba(31, 29, 36, .72)",
  "--text-faint": "rgba(31, 29, 36, .56)",
  "--glass": "rgba(255, 255, 255, .72)",
  "--glass-soft": "rgba(255, 255, 255, .5)",
  "--glass-strong": "rgba(255, 255, 255, .92)",
  "--glass-inset": "rgba(31, 29, 36, .05)",
  "--glass-line": "rgba(31, 29, 36, .12)",
  "--glass-edge": "rgba(31, 29, 36, .16)",
  "--glass-shadow": "0 18px 40px -26px rgba(31, 29, 36, .28)",
  "--glass-highlight": "rgba(255, 255, 255, .85)",
  "--glass-sheen": "rgba(255, 255, 255, .5)",
  "--glass-tint": "rgba(255, 255, 255, .5)",
  "--hover-tint": "rgba(31, 29, 36, .06)",
  "--primary": "#5b3bc0",
  "--primary-strong": "#4a2ca8",
  "--primary-soft": "rgba(91, 59, 192, .12)",
  "--accent": "#c2367f",
  "--focus-ring": "rgba(91, 59, 192, .25)",
};

export default function FormRenderer({ form, mode = "fill", onSubmit, submitting = false }) {
  const [sectionIndex, setSectionIndex] = useState(0);
  const [responses, setResponses] = useState({});
  const [errors, setErrors] = useState({});
  const [previewNotice, setPreviewNotice] = useState("");

  const allSections = form.sections || [];
  const allQuestions = allSections.flatMap((entry) => entry.questions || []);
  // A section with an unmet condition is skipped entirely, step count included.
  const sections = visibleSections(allSections, responses, allQuestions);
  const activeIndex = Math.min(sectionIndex, Math.max(sections.length - 1, 0));
  const section = sections[activeIndex];
  const isLastSection = activeIndex === sections.length - 1;

  const visibleAll = sections.flatMap((entry) =>
    visibleQuestions(entry.questions || [], responses, allQuestions)
  );

  function updateResponse(id, value) {
    setResponses((previous) => {
      const next = { ...previous, [id]: value };
      const changed = allQuestions.find((question) => question.id === id);
      if (!changed?.noRepeat || typeMeta(changed.type).kind !== "choice") return next;
      const claimed = new Set(pickedLabels(value).map((label) => label.trim().toLowerCase()));
      if (claimed.size === 0) return next;
      // Changing an earlier answer frees its old label and clears any later
      // question that was using the label now picked here.
      for (const other of allQuestions) {
        if (other.id === id || !other.noRepeat || typeMeta(other.type).kind !== "choice") continue;
        const otherValue = next[other.id];
        if (Array.isArray(otherValue)) {
          const kept = otherValue.filter(
            (entry) => !claimed.has(String(entry).trim().toLowerCase())
          );
          if (kept.length !== otherValue.length) next[other.id] = kept;
        } else if (
          typeof otherValue === "string" &&
          claimed.has(otherValue.trim().toLowerCase())
        ) {
          next[other.id] = "";
        }
      }
      return next;
    });
    // Clear a message as soon as the answer changes, so it never outlives its cause.
    setErrors((previous) => {
      if (!previous[id]) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function goNext() {
    const sectionErrors = validateSection(section, responses, allQuestions, visibleAll);
    if (Object.keys(sectionErrors).length > 0) {
      setErrors(sectionErrors);
      return;
    }
    setErrors({});
    // Look ahead in the full list, because the answer just given can hide or
    // reveal the section this step would have landed on.
    const from = allSections.findIndex((entry) => entry.id === section.id);
    for (let i = from + 1; i < allSections.length; i += 1) {
      if (!sectionIsVisible(allSections[i], responses, allQuestions)) continue;
      setSectionIndex(sections.findIndex((entry) => entry.id === allSections[i].id));
      return;
    }
  }

  function goBack() {
    setErrors({});
    setSectionIndex(Math.max(activeIndex - 1, 0));
  }

  function handleSubmit() {
    const allErrors = {};
    for (const entry of sections) {
      Object.assign(allErrors, validateSection(entry, responses, allQuestions, visibleAll));
    }
    if (Object.keys(allErrors).length > 0) {
      setErrors(allErrors);
      const firstSection = sections.findIndex((entry) =>
        entry.questions?.some((question) => allErrors[question.id])
      );
      if (firstSection >= 0) setSectionIndex(firstSection);
      return;
    }
    if (mode === "preview") {
      setPreviewNotice("Preview only. Responses aren't saved.");
      return;
    }

    // Answers to questions hidden by a condition are not part of the submission.
    const visible = {};
    for (const question of allQuestions) {
      if (!questionIsVisible(question, responses, allQuestions)) continue;
      if (responses[question.id] !== undefined) visible[question.id] = responses[question.id];
    }
    onSubmit?.(visible);
  }

  if (!section) return null;

  const theme = formTheme(form);
  const rootStyle = { maxWidth: "44rem", marginInline: "auto", width: "100%" };
  const headerStyle = {};
  if (theme?.bodyFont) {
    rootStyle.fontFamily = `'${theme.bodyFont}', 'DM Sans', system-ui, sans-serif`;
  }
  if (theme?.backgroundColor) {
    rootStyle.background = theme.backgroundColor;
    rootStyle.padding = "1.25rem";
    rootStyle.borderRadius = "1.5rem";
    if (isLightColor(theme.backgroundColor)) {
      Object.assign(rootStyle, LIGHT_SURFACE, { "--bg-base": theme.backgroundColor });
    }
  }
  if (theme?.headerColor) {
    const ink = inkFor(theme.headerColor);
    headerStyle.background = theme.headerColor;
    headerStyle.borderColor = "transparent";
    headerStyle["--text"] = ink;
    headerStyle["--text-muted"] = inkAlpha(ink, 0.78);
    headerStyle["--text-faint"] = inkAlpha(ink, 0.62);
    headerStyle["--primary"] = isLightColor(theme.headerColor) ? "#5b3bc0" : "#c4b5fd";
    headerStyle["--primary-strong"] = isLightColor(theme.headerColor) ? "#4a2ca8" : "#a78bfa";
  }
  const titleStyle = theme?.titleFont
    ? { fontFamily: `'${theme.titleFont}', 'Bricolage Grotesque', system-ui, sans-serif` }
    : undefined;

  return (
    <div className="grid gap-4" style={rootStyle}>
      <div
        className="glass-card p-6"
        style={Object.keys(headerStyle).length > 0 ? headerStyle : undefined}
      >
        <p className="kicker">Application</p>
        <h1 className="font-display text-2xl md:text-3xl font-bold mt-2" style={titleStyle}>
          {form.title}
        </h1>
        <RichText value={form.description} className="muted mt-2 leading-relaxed" />
      </div>

      {sections.length > 1 && (
        <div className="flex items-center gap-3">
          <div className="flex-1 h-1 rounded-full" style={{ background: "var(--glass-edge)" }}>
            <div
              className="h-1 rounded-full transition-all"
              style={{
                width: `${((activeIndex + 1) / sections.length) * 100}%`,
                background: "linear-gradient(90deg, var(--primary), var(--accent))",
              }}
            />
          </div>
          <p className="faint text-xs whitespace-nowrap">
            {activeIndex + 1} / {sections.length}
            {section.title ? ` · ${section.title}` : ""}
          </p>
        </div>
      )}

      <RichText value={section.description} className="muted text-sm" />

      {visibleQuestions(section.questions, responses, allQuestions).map((question) => (
        <QuestionField
          key={question.id}
          question={question}
          value={responses[question.id]}
          onChange={updateResponse}
          error={errors[question.id]}
          blocked={takenLabels(question, visibleAll, responses)}
        />
      ))}

      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={goBack} disabled={sectionIndex === 0} className="btn btn-secondary">
          Back
        </button>
        {isLastSection ? (
          <button type="button" onClick={handleSubmit} disabled={submitting} className="btn btn-primary">
            {submitting ? "Submitting…" : form.submitLabel || "Submit"}
          </button>
        ) : (
          <button type="button" onClick={goNext} className="btn btn-primary">
            Next
          </button>
        )}
      </div>

      {previewNotice && <p className="faint text-sm text-center">{previewNotice}</p>}
    </div>
  );
}
