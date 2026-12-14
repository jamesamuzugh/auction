"use client";

import { useActionState, useState } from "react";
import { Submit } from "./Form.tsx";
import { savePayoutAccountAction } from "@/app/actions.ts";
import type { Bank } from "@/lib/payments/types.ts";

export default function PayoutForm({
  banks,
  current,
}: {
  banks: Bank[];
  current: { method: "bank" | "mobile_money"; bank_code: string; account_number: string; account_name: string } | null;
}) {
  const [method, setMethod] = useState<"bank" | "mobile_money">(current?.method ?? "mobile_money");
  const options = banks.filter((b) => b.type === method);
  const saved = current?.method === method ? options.find((b) => b.code === current.bank_code) : undefined;
  const [state, action] = useActionState(savePayoutAccountAction, undefined);
  const [codeState, confirm] = useActionState(savePayoutAccountAction, undefined);
  const waiting = (state?.step === "code" && !codeState?.ok) || codeState?.step === "code";
  return (
    <div className="stack">
    <form action={action} className="stack">
      {state?.error && <div className="msg err" role="alert">{state.error}</div>}
      {state?.ok && !codeState && <div className="msg ok" role="status">{state.ok}</div>}
      <fieldset className="choices">
        <legend>Pay me by</legend>
        <label className="choice">
          <input type="radio" name="method" value="mobile_money" checked={method === "mobile_money"} onChange={() => setMethod("mobile_money")} />
          Mobile money
        </label>
        <label className="choice">
          <input type="radio" name="method" value="bank" checked={method === "bank"} onChange={() => setMethod("bank")} />
          Bank account
        </label>
      </fieldset>
      <label>
        {method === "bank" ? "Bank" : "Network"}
        <select name="bank" key={method} defaultValue={saved ? `${saved.code}|${saved.name}` : ""} required>
          <option value="" disabled>Choose one</option>
          {options.map((b) => (
            <option key={b.code} value={`${b.code}|${b.name}`}>{b.name}</option>
          ))}
        </select>
      </label>
      <div className="two">
        <label>
          {method === "bank" ? "Account number" : "Mobile money number"}
          <input name="account_number" inputMode="numeric" defaultValue={current?.account_number ?? ""} required />
        </label>
        <label>
          Name on the account
          <input name="account_name" defaultValue={current?.account_name ?? ""} required />
        </label>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        To protect your money we text a code to your verified phone before saving. After a change, payouts wait a day and we text you.
      </p>
      <div><Submit className={waiting ? "btn" : "btn primary"}>{waiting ? "Send another code" : "Continue"}</Submit></div>
    </form>
    {(waiting || codeState) && (
      <form action={confirm} className="stack">
        {codeState?.error && <div className="msg err" role="alert">{codeState.error}</div>}
        {codeState?.ok && <div className="msg ok" role="status">{codeState.ok}</div>}
        {!codeState?.ok && (
          <>
            <label>
              Code from the text
              <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required className="code-input" />
            </label>
            <div><Submit>Save payout details</Submit></div>
          </>
        )}
      </form>
    )}
    </div>
  );
}
