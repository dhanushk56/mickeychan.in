"use client";

import { useState } from "react";
import FormRenderer from "@/components/form-builder/FormRenderer";
import { AiScoreGauge, scoreTier } from "@/components/applications/AiScore";

const APPLICANT_COPY = {
  low: "Most of these answers read as written by hand.",
  mixed: "Some of these answers read as if a tool helped with the wording.",
  high: "Most of these answers read as if a tool wrote them.",
};

export default function ApplyForm({ form, formId }) {
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");

  async function handleSubmit(responses) {
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId, responses }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.error || "Unable to submit your application.");
      }
      setResult(body);
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    const check = result?.aiCheck;
    return (
      <div className="glass-card p-10 text-center animate-rise">
        <div className="glass-inset icon-button mx-auto mb-5" aria-hidden="true">✓</div>
        <p className="font-display text-2xl font-bold mb-2">Submitted</p>
        <p className="muted leading-relaxed">{form.successMessage}</p>
        {check && (
          <div className="ai-check ai-check-applicant">
            <AiScoreGauge score={check.score} size={190} />
            <p className="muted text-sm leading-relaxed">{APPLICANT_COPY[scoreTier(check.score)]}</p>
            <p className="faint text-xs leading-relaxed">
              This is a language model&apos;s estimate, not a decision. The team reads every answer.
            </p>
          </div>
        )}
        <p className="faint text-xs mt-6">You can close this page.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <FormRenderer form={form} mode="fill" onSubmit={handleSubmit} submitting={submitting} />
      {error && (
        <p className="badge badge-denied mx-auto" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
