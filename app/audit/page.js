import Link from "next/link";
import { getSession } from "@/lib/auth-guard";
import { can, resolveAdmin } from "@/lib/roles";
import PasswordGate from "@/components/PasswordGate";
import AuditLog from "@/components/admin/AuditLog";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Audit log",
  robots: { index: false, follow: false },
};

export default async function AuditPage() {
  const session = await getSession();

  if (!session.authenticated) {
    return <PasswordGate area="The audit log" />;
  }

  // Roles are read on every load, so the log closes as soon as the permission
  // is taken away rather than when the session expires.
  const access = await resolveAdmin(session.user.username);

  if (!access || !can(access, "audit.view")) {
    return (
      <div className="page">
        <div className="shell" style={{ maxWidth: "34rem" }}>
          <div className="glass-card p-8 text-center">
            <p className="font-display text-xl font-bold mb-2">Not your area</p>
            <p className="muted text-sm mb-6">
              Your role can&apos;t read the audit log. Ask an administrator for Read the audit log.
            </p>
            <Link href="/hub" className="btn btn-secondary">
              Back to the hub
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <AuditLog currentUser={access} />;
}
