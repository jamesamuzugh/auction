import Link from "next/link";
import { ConfirmEmailForm } from "@/components/CodeForms.tsx";

export const dynamic = "force-dynamic";

/** Opened from the confirm-your-email link. A button press confirms, so mail scanners that open links don't. */
export default async function VerifyEmail({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const t = (await searchParams).t ?? "";
  return (
    <div style={{ maxWidth: 520, margin: "0 auto", display: "grid", gap: 14 }}>
      <h1 style={{ marginBottom: 0 }}>Confirm your email</h1>
      {t ? (
        <ConfirmEmailForm token={t} />
      ) : (
        <div className="msg err">
          This link is missing its code. Ask for a new one on the <Link href="/account/verify">Verify page</Link>.
        </div>
      )}
    </div>
  );
}
