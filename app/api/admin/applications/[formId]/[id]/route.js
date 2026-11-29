import { NextResponse } from "next/server";
import { kvGet } from "@/lib/kv";
import { authorize } from "@/lib/admin-guard";
import { aiCheckEnabled, analyzeSubmission } from "@/lib/ai-check";
import {
  deleteSubmission,
  isValidStatus,
  listSubmissions,
  saveSubmission,
  statusMeta,
  withTimelineEvent,
} from "@/lib/applications";
import { logActivity } from "@/lib/activity-log";
import { addNotification } from "@/lib/notifications";

export const dynamic = "force-dynamic";
// The check runs inside this request, so the function needs room for the model.
export const maxDuration = 60;

// Runs, or re-runs, the AI check on one application. The console button uses
// this so a fixed key or model list can be tried without waiting for the next
// automatic pass.
export async function POST(request, { params }) {
  const { formId, id } = await params;
  const gate = await authorize("applications.view");
  if (gate.response) return gate.response;

  if (!aiCheckEnabled()) {
    return NextResponse.json(
      { error: "AI check is off. Add OPENROUTER_API_KEY to this deployment and redeploy." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const [form, submissions] = await Promise.all([
    kvGet(`formbuilder:form:${formId}`, null),
    listSubmissions(formId),
  ]);
  const index = submissions.findIndex((entry) => entry.id === id);
  if (index === -1) {
    return NextResponse.json({ error: "Application not found." }, { status: 404 });
  }
  if (!form) {
    return NextResponse.json(
      { error: "This form was deleted, so its answers cannot be scored." },
      { status: 400 }
    );
  }

  const { check, error } = await analyzeSubmission(form, submissions[index].responses);
  const who = submissions[index].memberUsername
    ? `@${submissions[index].memberUsername}'s`
    : "an applicant's";
  submissions[index] = {
    ...submissions[index],
    aiCheck: check,
    aiCheckError: error,
    aiCheckTriedAt: check ? null : new Date().toISOString(),
  };
  await saveSubmission(formId, submissions[index]);

  await logActivity({
    area: "admin",
    action: "application-ai-check",
    username: gate.session.user.username,
    detail: `Ran the AI check on ${who} application for "${submissions[index].formTitle || formId}"`,
    request,
  });

  return NextResponse.json(
    { ok: true, aiCheck: check, aiCheckError: error },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PATCH(request, { params }) {
  const { formId, id } = await params;
  const gate = await authorize("applications.review");
  if (gate.response) return gate.response;
  const session = gate.session;

  const body = await request.json().catch(() => ({}));
  const status = typeof body.status === "string" ? body.status : "";
  if (!isValidStatus(status)) {
    return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  }

  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";

  const submissions = await listSubmissions(formId);
  const index = submissions.findIndex((entry) => entry.id === id);
  if (index === -1) {
    return NextResponse.json({ error: "Application not found." }, { status: 404 });
  }

  const at = new Date().toISOString();
  submissions[index] = {
    ...withTimelineEvent(submissions[index], {
      status,
      note,
      by: session.user.username,
      at,
    }),
    status,
    reviewNote: status === "pending" ? "" : note,
    reviewedAt: status === "pending" ? null : at,
    reviewedBy: status === "pending" ? null : session.user.username,
  };
  await saveSubmission(formId, submissions[index]);

  const applicant = submissions[index].memberUsername;
  if (applicant) {
    const meta = statusMeta(status);
    await addNotification(applicant, {
      kind: "application",
      title: `Application: ${meta.label}`,
      body: `"${submissions[index].formTitle || formId}": ${meta.applicant}`,
      href: "/positions",
    });
  }
  await logActivity({
    area: "admin",
    action: "application-status",
    username: session.user.username,
    detail: `Marked ${applicant ? `@${applicant}'s` : "an applicant's"} application ` +
      `for "${submissions[index].formTitle || formId}" as ${status}`,
    request,
  });

  return NextResponse.json(
    { ok: true, application: submissions[index] },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(request, { params }) {
  const { formId, id } = await params;
  const gate = await authorize("applications.delete");
  if (gate.response) return gate.response;
  const session = gate.session;

  const submissions = await listSubmissions(formId);
  const target = submissions.find((entry) => entry.id === id);
  const next = submissions.filter((entry) => entry.id !== id);
  if (next.length === submissions.length) {
    return NextResponse.json({ error: "Application not found." }, { status: 404 });
  }

  await deleteSubmission(formId, id);

  await logActivity({
    area: "admin",
    action: "application-deleted",
    username: session.user.username,
    detail: `Deleted ${target?.memberUsername ? `@${target.memberUsername}'s` : "an applicant's"} ` +
      `application for "${target?.formTitle || formId}"`,
    request,
  });

  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
