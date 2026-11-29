"use client";

import { useEffect, useId } from "react";
import useBodyScrollLock from "@/lib/useBodyScrollLock";

// Three bands, each with its own gradient, so the colour of the arc moves with
// the score instead of painting a low score in red because the gradient ends there.
const TIERS = {
  low: { from: "#3ddc97", to: "#8bf0c8" },
  mixed: { from: "#ffc46b", to: "#ffe0a8" },
  high: { from: "#ff6b6b", to: "#ffa477" },
};

const ARC = "M 18 100 A 82 82 0 0 1 182 100";

export function scoreTier(score) {
  const value = Math.max(0, Math.min(100, Number(score) || 0));
  if (value < 35) return "low";
  if (value < 70) return "mixed";
  return "high";
}

const TIER_WORDS = {
  low: "Reads hand-written",
  mixed: "Mixed signals",
  high: "Reads machine-written",
};

export function AiScoreGauge({ score, label = "AI likelihood", size = 180 }) {
  const value = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  const tier = scoreTier(value);
  const gradientId = `ai-arc-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <div className="ai-gauge" style={{ width: size }}>
      <svg viewBox="0 0 200 112" width="100%" role="img" aria-label={`${label}: ${value} percent`}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={TIERS[tier].from} />
            <stop offset="100%" stopColor={TIERS[tier].to} />
          </linearGradient>
        </defs>
        <path
          d={ARC}
          fill="none"
          stroke="var(--glass-line)"
          strokeWidth="13"
          strokeLinecap="round"
          pathLength="100"
        />
        {value > 0 && (
          <path
            d={ARC}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth="13"
            strokeLinecap="round"
            pathLength="100"
            strokeDasharray={`${value} 100`}
          />
        )}
        <text x="100" y="88" textAnchor="middle" className="ai-gauge-value">
          {value}%
        </text>
      </svg>
      <p className="ai-gauge-label">{label}</p>
    </div>
  );
}

const APPLICANT_NOTES = {
  low: "Most of these answers read as written by hand.",
  mixed: "Some of these answers read as if a tool helped with the wording.",
  high: "Most of these answers read as if a tool wrote them.",
};

// The same card is used right after submitting and on the page an applicant
// comes back to, so the score reads the same in both places.
export function ApplicantAiCheck({ check, size = 180 }) {
  if (!check || typeof check.score !== "number") return null;
  return (
    <div className="ai-check ai-check-applicant">
      <AiScoreGauge score={check.score} size={size} />
      <p className="muted text-sm leading-relaxed">{APPLICANT_NOTES[scoreTier(check.score)]}</p>
      <p className="faint text-xs leading-relaxed">
        This is a language model&apos;s estimate, not a decision. The team reads every answer.
      </p>
    </div>
  );
}

// A reviewer sees the number and the headline; the full report opens on demand.
export function AiCheckPanel({ check, error, enabled = true, onOpen }) {
  if (!check || typeof check.score !== "number") {
    const message = !enabled
      ? "AI check is off. Add OPENROUTER_API_KEY to this deployment, then redeploy."
      : error || "No AI check is stored for this application yet.";
    return (
      <section className="ai-check">
        <p className="text-sm muted min-w-0 break-words">{message}</p>
      </section>
    );
  }

  const tier = scoreTier(check.score);
  return (
    <section className="ai-check">
      <div className="ai-check-head">
        <AiScoreGauge score={check.score} size={104} />
        <div className="grid gap-1 min-w-0">
          <p className="field-label">AI check</p>
          <p className="text-sm leading-relaxed line-clamp-3">
            {check.summary || APPLICANT_NOTES[tier]}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="faint text-xs">
          {TIER_WORDS[tier]}. Scored by {check.model || "a language model"}.
        </p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpen(check)}>
          AI report
        </button>
      </div>
    </section>
  );
}

export function AiReportDialog({ check, title, onClose }) {
  useBodyScrollLock();

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!check || typeof check.score !== "number") return null;
  const answers = Array.isArray(check.answers) ? check.answers : [];
  const tier = scoreTier(check.score);

  return (
    <div
      className="fixed inset-0 flex items-center justify-center p-4"
      // Above the nav bar, the back to top button and the footer art, all of which
      // are painted after the page content.
      style={{ zIndex: 200 }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-report-title"
    >
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 w-full h-full"
        style={{ background: "rgba(9, 6, 18, 0.55)", backdropFilter: "blur(12px)", cursor: "default" }}
        onClick={onClose}
      />
      <div
        className="glass-card relative w-full animate-rise flex flex-col"
        style={{ maxWidth: "36rem", maxHeight: "86vh" }}
      >
        <div className="flex items-start justify-between gap-3 p-6 pb-2">
          <div className="min-w-0">
            <p className="kicker">AI report</p>
            <h2 id="ai-report-title" className="font-display text-xl font-bold mt-1">
              {title || "Application"}
            </h2>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} autoFocus>
            Close
          </button>
        </div>

        <div className="overflow-y-auto px-6 pb-6 grid gap-4">
          <div className="ai-check">
            <div className="justify-self-center">
              <AiScoreGauge score={check.score} size={168} />
            </div>
            <p className="text-sm font-semibold text-center">{TIER_WORDS[tier]}</p>
            {check.summary && <p className="text-sm leading-relaxed">{check.summary}</p>}
          </div>

          {answers.length > 0 && (
            <div className="grid gap-2">
              <p className="field-label">Answer by answer</p>
              <ul className="ai-report-list">
                {answers.map((answer) => (
                  <li key={answer.id}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold min-w-0">{answer.title}</span>
                      <span className={`ai-check-score ai-check-score-${scoreTier(answer.score)}`}>
                        {answer.score}%
                      </span>
                    </div>
                    {answer.note && (
                      <p className="faint text-xs leading-relaxed mt-1">{answer.note}</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="faint text-xs">
            Scored by {check.model || "a language model"}. An estimate, not proof.
          </p>
        </div>
      </div>
    </div>
  );
}
