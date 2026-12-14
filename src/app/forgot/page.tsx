import { ForgotForm } from "@/components/CodeForms.tsx";

export const metadata = { title: "Reset your password · Bidwell" };

export default function Forgot() {
  return (
    <div className="card pad" style={{ maxWidth: 420, margin: "24px auto", display: "grid", gap: 12 }}>
      <h1 style={{ margin: 0 }}>Reset your password</h1>
      <p className="muted" style={{ margin: 0 }}>Enter your email and we&apos;ll text a code to your verified phone.</p>
      <ForgotForm />
    </div>
  );
}
