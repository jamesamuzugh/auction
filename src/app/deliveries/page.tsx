import { notFound } from "next/navigation";
import { db, requireUser } from "@/lib/server.ts";
import { deliveriesForPartner, deliveryAttempts, MAX_CODE_ATTEMPTS, MAX_DELIVERY_ATTEMPTS } from "@/lib/auctions.ts";
import { hoursText, MIN_HOURS_BETWEEN_ATTEMPTS } from "@/lib/rules.ts";
import { ORDER_LABEL, dateTime } from "@/lib/format.ts";
import DeliverForm, { FailedAttemptForm, PickupForm } from "@/components/DeliverForm.tsx";
import { earningsFor, owedTo } from "@/lib/riders.ts";
import { formatMoney } from "@/lib/money.ts";
import { failedAttemptPay, riderSharePercent } from "@/lib/rules.ts";

export const dynamic = "force-dynamic";

/** The delivery partner's job list: where to go, and the form to confirm each handover. */
export default async function Deliveries() {
  const me = await requireUser("/deliveries");
  if (me.role !== "courier") notFound();
  const d = db();
  const all = deliveriesForPartner(d, me.id);
  const open = all.filter((o) => o.status === "shipped");
  const returning = all.filter((o) => o.status === "returning");
  const done = all.filter((o) => o.status !== "shipped" && o.status !== "returning");
  return (
    <div style={{ maxWidth: 760, margin: "0 auto", display: "grid", gap: 18 }}>
      <div>
        <h1>Deliveries</h1>
        <p className="muted" style={{ margin: 0 }}>
          {me.company ?? me.name} · Photograph each item when you collect it and again at the handover. Confirm the handover with the
          winner&apos;s 6-digit delivery code. Use a signature only if the code really can&apos;t be given: Bidwell checks it before the
          seller is paid. If an item was fine in your pickup photo and damaged at handover, its price comes out of your pay.
        </p>
      </div>
      {(() => {
        const owed = owedTo(d, me.id);
        const pay = earningsFor(d, me.id, 30);
        return (
          <div className="card pad stack">
            <div className="spread">
              <h2 style={{ margin: 0 }}>Your pay</h2>
              <span className={`pill ${owed < 0 ? "err" : "ok"}`}>{owed < 0 ? `You owe ${formatMoney(-owed)}` : `${formatMoney(owed)} to be paid`}</span>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              You earn {riderSharePercent()}% of the delivery fee for each delivery the winner&apos;s code confirms (or Bidwell approves),
              the same for a return trip, and {formatMoney(Math.round(failedAttemptPay() * 100))} for each failed attempt Bidwell accepts.
            </p>
            {pay.length > 0 && (
              <div className="small">
                {pay.map((e) => (
                  <div key={e.id} className="spread">
                    <span className="muted">{dateTime(e.created_at)} · {e.note}</span>
                    <span>{formatMoney(e.amount_cents)}{e.status === "paid" ? " · paid" : ""}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}
      {returning.map((o) => (
        <div key={o.id} className="card pad dispute open" style={{ display: "grid", gap: 12 }}>
          <div className="spread">
            <h2 style={{ margin: 0 }}>Return to seller: order #{o.id}, {o.auction_title}</h2>
            <span className="pill err">{o.return_kind === "dispute" ? "Upheld report" : "Failed delivery"}</span>
          </div>
          {o.return_kind === "dispute" && (
            <address style={{ fontStyle: "normal" }}>
              First collect it from <strong>{o.ship_name}</strong> · {o.ship_phone}<br />
              {o.ship_line1}{o.ship_line2 && <>, {o.ship_line2}</>}, {o.ship_city}, {o.ship_region}
            </address>
          )}
          <div>Take it back to <strong>{o.seller_name}</strong>. Ask them for their 6-digit return code, or for their signature.</div>
          <DeliverForm orderId={o.id} codeLocked={o.delivery_code_attempts >= MAX_CODE_ATTEMPTS} mode="return" />
        </div>
      ))}
      {open.length === 0 && returning.length === 0 && <div className="card empty-state">No deliveries waiting.</div>}
      {open.map((o) => (
        <div key={o.id} className="card pad" style={{ display: "grid", gap: 12 }}>
          <div className="spread">
            <h2 style={{ margin: 0 }}>Order #{o.id}: {o.auction_title}</h2>
            {o.tracking_number && <span className="pill">{o.tracking_number}</span>}
          </div>
          <address style={{ fontStyle: "normal" }}>
            <strong>{o.ship_name}</strong> · {o.ship_phone}<br />
            {o.ship_line1}{o.ship_line2 && <>, {o.ship_line2}</>}<br />
            {o.ship_city}, {o.ship_region} {o.ship_postal} · {o.ship_country}
          </address>
          {!o.picked_up_at ? (
            <>
              <div>First collect it from <strong>{o.seller_name}</strong> (assigned {o.shipped_at && dateTime(o.shipped_at)}).</div>
              <PickupForm orderId={o.id} />
            </>
          ) : (
          <>
          <div className="small muted">Collected from {o.seller_name} · {dateTime(o.picked_up_at)}</div>
          {(() => {
            const tries = deliveryAttempts(d, o.id).filter((t) => !t.voided);
            if (tries.length >= MAX_DELIVERY_ATTEMPTS)
              return <div className="msg note">All {MAX_DELIVERY_ATTEMPTS} attempts are recorded. Keep the item safe: Bidwell is checking them and will tell you whether to return it or try again.</div>;
            return (
              <>
                {tries.length > 0 && (
                  <div className="small">
                    {tries.map((t) => (
                      <div key={t.id} className="muted">Attempt {t.attempt_no}: {dateTime(t.created_at)} · {t.note}</div>
                    ))}
                  </div>
                )}
                <DeliverForm orderId={o.id} codeLocked={o.delivery_code_attempts >= MAX_CODE_ATTEMPTS} />
                <details>
                  <summary className="small"><strong>Couldn&apos;t deliver?</strong> Record a failed attempt</summary>
                  <div style={{ marginTop: 12 }}><FailedAttemptForm orderId={o.id} attempt={tries.length + 1} max={MAX_DELIVERY_ATTEMPTS} gapText={hoursText(MIN_HOURS_BETWEEN_ATTEMPTS)} /></div>
                </details>
              </>
            );
          })()}
          </>
          )}
        </div>
      ))}
      {done.length > 0 && (
        <div className="card table-wrap">
          <table className="list">
            <thead><tr><th>Delivered</th><th>Order</th><th>Proof</th><th>Status</th></tr></thead>
            <tbody>
              {done.map((o) => (
                <tr key={o.id}>
                  <td className="small">{o.delivered_at ? dateTime(o.delivered_at) : "—"}</td>
                  <td>#{o.id} {o.auction_title}</td>
                  <td className="small">{o.delivery_method === "code" ? "Code" : o.delivery_method === "signature" ? "Signature" : o.delivery_method === "admin" ? "Bidwell" : "—"}{o.delivery_recipient && ` · ${o.delivery_recipient}`}</td>
                  <td className="small">{ORDER_LABEL[o.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
