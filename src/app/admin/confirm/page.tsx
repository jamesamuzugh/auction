import { redirect } from "next/navigation";
import { requireUser } from "@/lib/server.ts";
import { AdminCodeForm } from "@/components/CodeForms.tsx";

export const dynamic = "force-dynamic";

/** Admins confirm a code texted to their verified phone once per sign-in. */
export default async function AdminConfirm() {
  const me = await requireUser("/admin");
  if (me.isAdmin) redirect("/admin");
  if (!me.adminNeedsCode) redirect("/");
  return (
    <div className="card pad" style={{ maxWidth: 420, margin: "24px auto", display: "grid", gap: 12 }}>
      <h1 style={{ margin: 0 }}>Confirm it&apos;s you</h1>
      <p className="muted" style={{ margin: 0 }}>Admin pages move money, so we text a code to your phone each time you sign in.</p>
      <AdminCodeForm />
    </div>
  );
}
