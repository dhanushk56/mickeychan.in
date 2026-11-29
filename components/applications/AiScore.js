"use client";

import { useId } from "react";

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

export function AiCheckPanel({ check, error, enabled = true, busy = false, onRetry }) {
  if (!check || typeof check.score !== "number") {
    const message = !enabled
      ? "AI check is off. Add OPENROUTER_API_KEY to this deployment, redeploy, then run it again."
      : error || "No AI check is stored for this application yet.";
    return (
      <section className="ai-check">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm muted min-w-0 break-words">{message}</p>
          {enabled && onRetry && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={onRetry}
            >
              {busy ? "Checking…" : "Run AI check"}
            </button>
          )}
        </div>
      </section>
    );
  }
  const answers = Array.isArray(check.answers) ? check.answers : [];

  return (
    <section className="ai-check">
      <div className="ai-check-head">
        <AiScoreGauge score={check.score} size={132} />
        <div className="grid gap-1 min-w-0">
          <p className="field-label">AI check</p>
          {check.summary ? (
            <p className="text-sm leading-relaxed">{check.summary}</p>
          ) : (
            <p className="text-sm muted">No overall note came back.</p>
          )}
        </div>
      </div>

      {answers.length > 0 && (
        <ul className="ai-check-list">
          {answers.map((answer) => (
            <li key={answer.id}>
              <span className={`ai-check-score ai-check-score-${scoreTier(answer.score)}`}>
                {answer.score}%
              </span>
              <span className="min-w-0">
                <span className="faint">{answer.title}</span>
                {answer.note ? <span> {answer.note}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}

      <p className="faint text-xs">
        Scored by {check.model || "a language model"}. An estimate, not proof.
      </p>
    </section>
  );
}
