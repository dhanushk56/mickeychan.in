import { NextResponse } from "next/server";
import { refreshPublic } from "@/lib/revalidate";
import { kvGet, kvSet } from "@/lib/kv";
import { importFromGoogleForms } from "@/lib/form-builder/google-import";
import { getSessionFromCookies } from "@/lib/auth";
import { authorize } from "@/lib/admin-guard";
import { logActivity } from "@/lib/activity-log";

const INDEX_KEY = "formbuilder:index";

export const dynamic = "force-dynamic";

export async function POST(request) {
  const gate = await authorize("forms.create");
  if (gate.response) return gate.response;

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return NextResponse.json({ error: "Give the form a name." }, { status: 400 });
  }
  if (name.length > 120) {
    return NextResponse.json({ error: "Keep the name under 120 characters." }, { status: 400 });
  }

  let imported;
  try {
    imported = await importFromGoogleForms(body?.url, name);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 400;
    return NextResponse.json(
      { error: error?.message || "Could not import that form." },
      { status }
    );
  }

  const id = crypto.randomUUID().slice(0, 8);
  const now = new Date().toISOString();
  const form = {
    ...imported.form,
    id,
    title: name,
    published: false,
    createdAt: now,
    updatedAt: now,
  };

  await kvSet(`formbuilder:form:${id}`, form);

  const index = await kvGet(INDEX_KEY, []);
  index.unshift({ id, title: form.title, published: false, createdAt: now, updatedAt: now });
  await kvSet(INDEX_KEY, index);
  refreshPublic("forms");

  await logActivity({
    area: "admin",
    action: "form-created",
    username: (await getSessionFromCookies())?.user?.username || "Admin",
    detail: `Created a new form (/${id}) from Google Forms, saved as a draft`,
    request,
  });

  return NextResponse.json({ id, warnings: imported.warnings });
}
