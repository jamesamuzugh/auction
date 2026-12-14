"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { Submit } from "./Form.tsx";
import {
  confirmAdminCodeAction,
  confirmEmailAction,
  requestResetAction,
  resetPasswordAction,
  sendAdminCodeAction,
  sendEmailLinkAction,
} from "@/app/actions.ts";
import type { FormState } from "@/lib/server.ts";

function Msg({ state }: { state: FormState }) {
  return (
    <>
      {state?.error && <div className="msg err" role="alert">{state.error}</div>}
      {state?.ok && <div className="msg ok" role="status">{state.ok}</div>}
    </>
  );
}

/** Password reset: email, then the texted code and a new password. */
export function ForgotForm() {
  const [email, setEmail] = useState("");
  const [sent, send] = useActionState(requestResetAction, undefined);
  const [done, reset] = useActionState(resetPasswordAction, undefined);
  const step2 = sent?.step === "code" || done?.step === "code";
  return (
    <div className="stack">
      <form action={send} className="stack">
        <Msg state={sent} />
        <label>
          Email
          <input name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <Submit className={step2 ? "btn" : "btn primary"}>{step2 ? "Send another code" : "Text me a code"}</Submit>
      </form>
      {step2 && (
        <form action={reset} className="stack">
          <Msg state={done} />
          <input type="hidden" name="email" value={email} />
          <label>
            Code from the text
            <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required className="code-input" />
          </label>
          <label>
            New password <span className="hint">At least 8 characters</span>
            <input name="password" type="password" autoComplete="new-password" minLength={8} required />
          </label>
          <Submit>Set new password</Submit>
        </form>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        We text the code to the phone you verified. No verified phone? Contact Bidwell. <Link href="/login">Back to sign in</Link>
      </p>
    </div>
  );
}

/** The admin second step: text a code to the admin's verified phone, then enter it. */
export function AdminCodeForm() {
  const [sent, send] = useActionState(sendAdminCodeAction, undefined);
  const [done, confirm] = useActionState(confirmAdminCodeAction, undefined);
  return (
    <div className="stack">
      <form action={send} className="stack">
        <Msg state={sent} />
        <Submit className={sent?.step ? "btn" : "btn primary"}>{sent?.step ? "Send another code" : "Text me a code"}</Submit>
      </form>
      {(sent?.step === "code" || done?.step === "code") && (
        <form action={confirm} className="stack">
          <Msg state={done} />
          <label>
            Code
            <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required className="code-input" />
          </label>
          <Submit>Open admin</Submit>
        </form>
      )}
    </div>
  );
}

/** The button on the page the confirm-email link opens. */
export function ConfirmEmailForm({ token }: { token: string }) {
  const [state, confirm] = useActionState(confirmEmailAction, undefined);
  if (state?.ok)
    return (
      <div className="msg ok" role="status">
        {state.ok} <Link href="/account/verify"><strong>Carry on verifying your account</strong></Link>
      </div>
    );
  return (
    <form action={confirm} className="stack">
      <Msg state={state} />
      <input type="hidden" name="t" value={token} />
      <p style={{ margin: 0 }}>Press the button to confirm this email address for your Bidwell account.</p>
      <div><Submit>Confirm my email</Submit></div>
    </form>
  );
}

/** Sends (or resends) the confirm-email link. In demo mode the link is shown here instead. */
export function SendEmailLinkForm({ again }: { again?: boolean }) {
  const [state, send] = useActionState(sendEmailLinkAction, undefined);
  const demo = state?.step?.startsWith("http") ? state.step : null;
  return (
    <form action={send} className="stack">
      {state?.error && <div className="msg err" role="alert">{state.error}</div>}
      {state?.ok && (
        <div className="msg ok" role="status">
          {demo ? <>Demo mode, no email was sent. <a href={demo}><strong>Open the confirm link</strong></a></> : state.ok}
        </div>
      )}
      <div><Submit className={again ? "btn" : "btn primary"}>{again ? "Send the link again" : "Email me a link"}</Submit></div>
    </form>
  );
}
