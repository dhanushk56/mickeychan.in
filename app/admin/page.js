import Link from "next/link";
import { getSession } from "@/lib/auth-guard";
import { can, resolveAdmin } from "@/lib/roles";
import PasswordGate from "@/components/PasswordGate";
import AdminDashboard from "@/components/admin/AdminDashboard";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

export default async function AdminPage() {
  const session = await getSession();

  if (!session.authenticated) {
    return <PasswordGate area="The admin console" />;
  }

  // The role is read from storage on every load, so a permission taken away
  // applies on the next page view instead of when the 12 hour session ends.
  const access = await resolveAdmin(session.user.username);

  if (!access || !can(access, "console.view")) {
    return (
      <div className="page">
        <div className="shell" style={{ maxWidth: "34rem" }}>
          <div className="glass-card p-8 text-center">
            <p className="font-display text-xl font-bold mb-2">No console access</p>
            <p className="muted text-sm mb-6">
              @{session.user.username} can sign in, but this role does not include the console.
              Ask an administrator to turn on Open the admin console.
            </p>
            <Link href="/hub" className="btn btn-secondary">
              Back to the hub
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <AdminDashboard currentUser={access} />;
}
