"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ConfirmDialog";
import { trapTab } from "@/components/ui/dialog-helpers";
import { FORM_TEMPLATE_OPTIONS } from "@/lib/form-builder/templates";
import useBodyScrollLock from "@/lib/useBodyScrollLock";

function ImportDialog({ onClose, onDone }) {
  useBodyScrollLock();
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/form-builder/forms/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), url: link.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not import that form.");
      if (Array.isArray(body.warnings) && body.warnings.length > 0) {
        setResult({ id: body.id, warnings: body.warnings });
        setBusy(false);
        return;
      }
      onDone(body.id);
    } catch (err) {
      setError(err.message || "Could not import that form.");
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-form-title"
    >
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 w-full h-full"
        style={{ background: "rgba(9, 6, 18, 0.55)", backdropFilter: "blur(12px)", cursor: "default" }}
        onClick={() => {
          if (!busy) onClose();
        }}
      />
      <form
        onSubmit={submit}
        onKeyDown={trapTab}
        className="glass-card p-6 relative w-full animate-rise grid gap-3"
        style={{ maxWidth: "30rem", maxHeight: "90vh", overflowY: "auto" }}
      >
        <span className="badge badge-neutral">Import</span>
        <h2 id="import-form-title" className="font-display text-xl font-bold">
          Import from Google Forms
        </h2>
        {result ? (
          <>
            <p className="text-sm font-semibold">The form is ready, with a few notes</p>
            <ul className="muted text-sm grid gap-1" style={{ paddingLeft: "1.1rem", listStyle: "disc" }}>
              {result.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2 mt-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onDone(result.id)}>
                Open the form
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="muted text-sm leading-relaxed">
              Paste a link to a Google Form that anyone can open. The form is saved as a draft with
              its sections, questions, answer rules, error messages, section jumps, text formatting
              and fonts. Imported forms use the site's colors.
            </p>
            <label className="field">
              <span className="field-label">Form name</span>
              <input
                className="input"
                value={name}
                maxLength={120}
                required
                autoFocus
                disabled={busy}
                placeholder="e.g. Editor application"
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">Google Form link</span>
              <input
                className="input"
                inputMode="url"
                value={link}
                required
                disabled={busy}
                placeholder="https://docs.google.com/forms/d/e/..."
                onChange={(event) => setLink(event.target.value)}
              />
            </label>
            <p className="faint text-xs">
              Forms that need a Google sign-in cannot be read. Cooldowns and other site settings
              start at their defaults and can be edited after the import.
            </p>
            {error && (
              <p className="badge badge-denied" role="alert">
                {error}
              </p>
            )}
            <div className="flex flex-wrap gap-2 mt-2">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {busy ? "Importing…" : "Import form"}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy}>
                Cancel
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

export default function FormsList({ initialForms, currentUser }) {
  const router = useRouter();
  const [forms, setForms] = useState(initialForms);
  const [creating, setCreating] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [dialog, askConfirm] = useConfirm();

  async function createForm({ templateId: template = "", fromFormId = "" } = {}) {
    setCreating(true);
    setError("");
    try {
      const response = await fetch("/api/form-builder/forms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(template ? { templateId: template } : fromFormId ? { fromFormId } : {}),
      });
      if (!response.ok) throw new Error("Could not create a new form.");
      const { id } = await response.json();
      router.push(`/form-builder/${id}`);
    } catch (err) {
      setError(err.message);
      setCreating(false);
    }
  }

  async function deleteForm(id) {
    const ok = await askConfirm({
      title: "Delete this form?",
      description: "Past submissions are kept, but the form itself can't be recovered.",
      confirmLabel: "Delete form",
    });
    if (!ok) return;
    const previous = forms;
    setForms((current) => current.filter((form) => form.id !== id));
    try {
      const response = await fetch(`/api/form-builder/forms/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Could not delete that form.");
    } catch (err) {
      setForms(previous);
      setError(err.message);
    }
  }

  function copyLink(id) {
    const url = `${window.location.origin}/form-builder/apply/${id}`;
    navigator.clipboard?.writeText(url).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 2000);
    });
  }

  return (
    <div className="page">
      <div className="shell" style={{ maxWidth: "62rem" }}>
        <div className="admin-header mb-6">
          <div>
            <p className="kicker">Form builder</p>
            <h1 className="display-lg mt-2">Your forms</h1>
            <p className="muted mt-2 text-sm">
              Create application forms, publish them to the positions page, and review answers in the admin console.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/admin" className="btn btn-secondary btn-sm">
              Admin console
            </Link>
            <a href="/api/auth/logout" className="btn btn-ghost">
              Lock
            </a>
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
          <div className="flex flex-wrap items-end gap-2">
            <button
              type="button"
              onClick={() => createForm({ templateId })}
              disabled={creating}
              className="btn btn-primary"
            >
              {creating ? "Creating…" : templateId ? "+ Create from template" : "+ Create new form"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setImportOpen(true)}
            >
              Import Google Form
            </button>
            <label className="field" style={{ minWidth: "15rem" }}>
              <span className="field-label">Start from a template</span>
              <select
                className="select"
                value={templateId}
                onChange={(event) => setTemplateId(event.target.value)}
              >
                <option value="">Blank form</option>
                {FORM_TEMPLATE_OPTIONS.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <span className="faint text-xs">{forms.length} forms</span>
        </div>

        {templateId && (
          <p className="faint text-xs mb-3">
            {FORM_TEMPLATE_OPTIONS.find((template) => template.id === templateId)?.description}
          </p>
        )}

        {error && <p className="badge badge-denied mb-4">{error}</p>}

        {forms.length === 0 ? (
          <div className="empty-state">
            <p className="font-display text-lg font-bold">No forms yet</p>
            <p className="muted text-sm max-w-md">
              Create your first form to start collecting applications. You can add sections,
              questions, and publish it when it&apos;s ready.
            </p>
            <button
              type="button"
              onClick={() => createForm({ templateId })}
              className="btn btn-primary btn-sm mt-2"
              disabled={creating}
            >
              + Create your first form
            </button>
          </div>
        ) : (
          <div className="grid gap-3">
            {forms.map((form) => (
              <article key={form.id} className="glass-card application-card">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Link href={`/form-builder/${form.id}`} className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-lg font-bold">{form.title || "Untitled form"}</h2>
                      <span className={`badge ${form.published === false ? "badge-neutral" : "badge-accepted"}`}>
                        {form.published === false ? "Draft" : "Live"}
                      </span>
                    </div>
                    <p className="faint text-xs mt-1">
                      Updated {form.updatedAt ? new Date(form.updatedAt).toLocaleString() : "-"}
                    </p>
                  </Link>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyLink(form.id)}>
                      {copiedId === form.id ? "Copied!" : "Copy apply link"}
                    </button>
                    <Link href={`/form-builder/${form.id}`} className="btn btn-secondary btn-sm">
                      Edit
                    </Link>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => createForm({ fromFormId: form.id })}
                      disabled={creating}
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteForm(form.id)}
                      className="btn btn-ghost"
                      style={{ color: "var(--danger)" }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
            </div>
      {importOpen && (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onDone={(id) => router.push(`/form-builder/${id}`)}
        />
      )}
      {dialog}
    </div>
  );
}
