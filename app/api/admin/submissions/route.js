import { NextResponse } from "next/server";
import { kvGet, kvIncr } from "@/lib/kv";
import { authorize, authorizeAny } from "@/lib/admin-guard";
import { can } from "@/lib/roles";
import { clearSubmissions, listSubmissions, saveSubmission } from "@/lib/applications";
import { listMembers } from "@/lib/members";
import { annotateBlacklist } from "@/lib/blacklist";
import { logActivity } from "@/lib/activity-log";
import { aiCheckEnabled, analyzeSubmission } from "@/lib/ai-check";

export const dynamic = "force-dynamic";
// Scoring the applications that predate the check can hold this response open.
export const maxDuration = 60;

// Two checks per console load is enough to fill a backlog without turning every
// refresh into a batch job. Older applications are scored over the next polls.
const BACKFILL_PER_LOAD = 2;
const CLAIM_SECONDS = 600;
// A failed check is tried again after ten minutes, so fixing the key or the model
// list shows up on the next few console refreshes instead of the next day.
const RETRY_AFTER_MS = 10 * 60 * 1000;

function aiCheckDue(submission) {
  if (submission.aiCheck) return false;
  if (!submission.aiCheckTriedAt) return true;
  const tried = new Date(submission.aiCheckTriedAt).getTime();
  return Number.isNaN(tried) || Date.now() - tried > RETRY_AFTER_MS;
}

// Applications submitted before the check existed, or while no key was set,
// carry no score. This fills them in place so the console shows the same panel
// for every application instead of only the new ones.
async function backfillAiChecks(index, perForm) {
  let scored = 0;
  for (let i = 0; i < index.length && scored < BACKFILL_PER_LOAD; i += 1) {
    const list = perForm[i];
    for (let j = 0; j < list.length && scored < BACKFILL_PER_LOAD; j += 1) {
      const submission = list[j];
      if (!aiCheckDue(submission)) continue;
      const formId = submission.formId || index[i].id;
      // The claim keeps two open console tabs from paying for the same check.
      const claim = await kvIncr(`ai-check:run:${formId}:${submission.id}`, CLAIM_SECONDS);
      if (claim > 1) continue;
      const form = await kvGet(`formbuilder:form:${formId}`, null);
      const { check, error } = form
        ? await analyzeSubmission(form, submission.responses)
        : { check: null, error: "The form was deleted, so its answers cannot be scored." };
      const next = {
        ...submission,
        aiCheck: check,
        aiCheckError: error,
        ...(check ? {} : { aiCheckTriedAt: new Date().toISOString() }),
      };
      await saveSubmission(formId, next);
      list[j] = next;
      scored += 1;
    }
  }
}

export async function GET() {
  const gate = await authorizeAny(["applications.view", "forms.view", "accounts.view"]);
  if (gate.response) return gate.response;

  const [index, members] = await Promise.all([
    kvGet("formbuilder:index", []),
    listMembers(),
  ]);
  const accounts = await annotateBlacklist(members);

  const perForm = await Promise.all(
    index.map(async (entry) => {
      const submissions = await listSubmissions(entry.id);
      return submissions.map((submission) => ({
        ...submission,
        status: submission.status || "pending",
        formTitle: submission.formTitle || entry.title,
      }));
    })
  );

  if (aiCheckEnabled() && can(gate.access, "applications.view")) {
    await backfillAiChecks(index, perForm);
  }

  const applications = perForm
    .flat()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const forms = index.map((entry, i) => ({
    ...entry,
    submissions: perForm[i].length,
    pending: perForm[i].filter((s) => s.status === "pending").length,
  }));

  return NextResponse.json(
    {
      applications,
      forms,
      accounts,
      aiCheckStatus: { enabled: aiCheckEnabled() },
      generatedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export async function DELETE(request) {
  const gate = await authorize("applications.clear");
  if (gate.response) return gate.response;
  const session = gate.session;

  const index = await kvGet("formbuilder:index", []);
  const cleared = await Promise.all(
    index.map(async (entry) => {
      const submissions = await listSubmissions(entry.id);
      await clearSubmissions(entry.id);
      return submissions.length;
    })
  );
  const total = cleared.reduce((sum, count) => sum + count, 0);

  await logActivity({
    area: "admin",
    action: "applications-cleared",
    username: session.user.username,
    detail:
      `Deleted all ${total} application${total === 1 ? "" : "s"} across ` +
      `${index.length} form${index.length === 1 ? "" : "s"}`,
    request,
  });

  return NextResponse.json(
    { ok: true, cleared: index.length },
    { headers: { "Cache-Control": "no-store" } }
  );
}
