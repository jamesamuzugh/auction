import Link from "next/link";
import { db, moveMoney, requireAdmin } from "@/lib/server.ts";
import { formatMoney } from "@/lib/money.ts";
import { ORDER_LABEL, dateTime } from "@/lib/format.ts";
import {
  adminAwaitingPayment,
  adminDeliveryChecks,
  adminDisputes,
  adminMismatchedPayments,
  adminPhonesMissing,
  adminStruck,
  adminToAssign,
  processingPercent,
  adminHeldOrders,
  adminOverview,
  adminPayouts,
  adminRefunds,
  feePercent,
} from "@/lib/escrow.ts";
import { payoutProvider } from "@/lib/payments/index.ts";
import { AdminMarkPaidForm, AssignCourierForm } from "@/components/OrderForms.tsx";
import { linkedAccountReport, loyalBidders } from "@/lib/linked.ts";
import { MAX_STRIKES } from "@/lib/rules.ts";
import AdminButton from "@/components/AdminButton.tsx";
import { AddPartnerForm, RemovePartnerButton, RiderPaidButton } from "@/components/PartnerForms.tsx";
import { listDeliveryPartners, needsInsuredCourier } from "@/lib/auctions.ts";
import { ridersOwed } from "@/lib/riders.ts";
import { failedAttemptPay, insuredCourierAbove, riderSharePercent } from "@/lib/rules.ts";
import Countdown from "@/components/Countdown.tsx";
import { DeliveryRatesForm, ReviewIdForm } from "@/components/VerifyForms.tsx";
import { DOC_TYPES, pendingIdChecks, recentIdDecisions } from "@/lib/verify.ts";
import { deliveryRates } from "@/lib/delivery.ts";
import { BANDS, SIZES } from "@/lib/places.ts";
import { CURRENCY } from "@/lib/money.ts";

export const dynamic = "force-dynamic";

const PILL: Record<string, string> = {
  failed: "err", waiting_details: "err", manual: "err", pending: "accent", processing: "accent", paid: "ok", processed: "ok",
};
const WORD: Record<string, string> = {
  failed: "Failed", waiting_details: "No payout details", manual: "Refund by hand", pending: "Queued",
  processing: "Processing", paid: "Paid", processed: "Refunded",
};

export default async function Admin() {
  await requireAdmin();
  const d = db();
  await moveMoney();
  const ov = adminOverview(d);
  const open = adminDisputes(d, "open");
  const closed = adminDisputes(d, "closed").slice(0, 20);
  const held = adminHeldOrders(d);
  const unpaid = adminAwaitingPayment(d);
  const payouts = adminPayouts(d);
  const refunds = adminRefunds(d);
  const provider = payoutProvider();
  const partners = listDeliveryPartners(d);
  const idChecks = pendingIdChecks(d);
  const idDone = recentIdDecisions(d, 10);
  const toAssign = adminToAssign(d);
  const checks = adminDeliveryChecks(d);
  const giveBack = adminMismatchedPayments(d);
  const struck = adminStruck(d);
  const linked = linkedAccountReport(d);
  const loyal = loyalBidders(d);
  const partnerOptions = partners.map((p) => ({ id: p.id, insured: !!p.insured, label: `${p.company ? `${p.company} (${p.name})` : p.name}${p.insured ? " · insured" : ""}` }));
  const owedRiders = ridersOwed(d);
  const photo = (f: string | null, alt: string) =>
    f ? (
      <a href={`/api/kyc/${f}`} target="_blank" rel="noopener">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/api/kyc/${f}`} alt={alt} className="kyc" />
      </a>
    ) : null;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="spread">
        <h1 style={{ margin: 0 }}>Bidwell admin</h1>
        <AdminButton op="run">Run releases and payouts now</AdminButton>
      </div>
      <div className="stats">
        <div className="card"><span className="small muted">Held in escrow</span><span className="v">{formatMoney(ov.heldCents)}</span></div>
        <div className="card"><span className="small muted">Frozen by reports</span><span className="v">{formatMoney(ov.frozenCents)}</span></div>
        <div className="card"><span className="small muted">Owed to sellers</span><span className="v">{formatMoney(ov.owedCents)}</span></div>
        <div className="card"><span className="small muted">Fees earned ({feePercent()}%)</span><span className="v">{formatMoney(ov.feesCents)}</span></div>
        <div className="card"><span className="small muted">Delivery fees due to partners</span><span className="v">{formatMoney(ov.deliveryCents)}</span></div>
        <div className="card"><span className="small muted">Est. payment costs ({processingPercent()}%)</span><span className="v">{formatMoney(ov.processingCents)}</span></div>
      </div>
      {!provider && <div className="msg err">No payout provider is connected, so released funds queue up until Paystack keys are set.</div>}
      {adminPhonesMissing() && (
        <div className="msg err">
          Admin access only checks email addresses. Set ADMIN_PHONES to each admin&apos;s phone number so admins must also confirm a texted
          code. Without it, anyone who signs up with an admin email first becomes an admin.
        </div>
      )}

      <section>
        <h2>Needs a delivery partner {toAssign.length > 0 && <span className="pill err">{toAssign.length}</span>}</h2>
        <p className="small muted" style={{ marginTop: -6 }}>Paid orders. Bidwell picks the partner, never the seller.</p>
        <div className="card table-wrap">
          {toAssign.length === 0 ? <div className="empty-state">Nothing to assign.</div> : (
            <table className="list">
              <thead><tr><th>Order</th><th>Route</th><th>Seller ready?</th><th>Assign</th></tr></thead>
              <tbody>
                {toAssign.map((o) => (
                  <tr key={o.id}>
                    <td><Link href={`/orders/${o.id}`}>{o.auction_title}</Link><div className="small muted">{o.seller_name}</div></td>
                    <td className="small">{o.pickup_city}, {o.pickup_region} → {o.ship_city}, {o.ship_region}</td>
                    <td className="small">{o.ready_at ? dateTime(o.ready_at) : o.ship_by ? <>Not yet · due <Countdown endsAt={o.ship_by} /></> : "Not yet"}</td>
                    <td style={{ minWidth: 280 }}><AssignCourierForm orderId={o.id} partners={needsInsuredCourier(o) ? partnerOptions.filter((p) => p.insured) : partnerOptions} />
                      {needsInsuredCourier(o) && <div className="small muted">Over {formatMoney(Math.round(insuredCourierAbove() * 100))}: insured courier companies only.</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2>Delivery checks {checks.signatures.length + checks.failed.length > 0 && <span className="pill err">{checks.signatures.length + checks.failed.length}</span>}</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Signature deliveries (no code) and orders with every failed attempt recorded. Open each to look at the photos and decide.
        </p>
        <div className="card table-wrap">
          {checks.signatures.length + checks.failed.length === 0 ? <div className="empty-state">Nothing to check.</div> : (
            <table className="list">
              <tbody>
                {checks.signatures.map((o) => (
                  <tr key={`s${o.id}`}><td><Link href={`/orders/${o.id}`}>{o.auction_title}</Link></td><td>Signature delivery by {o.carrier}</td><td className="small">{dateTime(o.delivered_at)}</td></tr>
                ))}
                {checks.failed.map((o) => (
                  <tr key={`f${o.id}`}><td><Link href={`/orders/${o.id}`}>{o.auction_title}</Link></td><td>Failed attempts by {o.carrier}</td><td></td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {giveBack.length > 0 && (
        <section>
          <h2>Payments to give back <span className="pill err">{giveBack.length}</span></h2>
          <p className="small muted" style={{ marginTop: -6 }}>
            These arrived but didn&apos;t count: an old checkout after the address changed, or the wrong amount. Refund each one in your
            Paystack dashboard using its reference.
          </p>
          <div className="card table-wrap">
            <table className="list">
              <thead><tr><th>Order</th><th>Buyer</th><th>Amount</th><th>Reference</th></tr></thead>
              <tbody>
                {giveBack.map((p) => (
                  <tr key={p.id}><td><Link href={`/orders/${p.order_id}`}>{p.auction_title}</Link></td><td>{p.buyer_name}</td><td>{formatMoney(p.amount_cents)}</td><td className="small">{p.reference}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section>
        <h2>Reported problems {open.length > 0 && <span className="pill err">{open.length} open</span>}</h2>
        <div className="card table-wrap">
          {open.length === 0 ? <div className="empty-state">No open reports.</div> : (
            <table className="list">
              <thead><tr><th>Order</th><th>Problem</th><th>Amount</th><th>Seller replied</th><th>Buyer&apos;s reports</th><th>Opened</th><th></th></tr></thead>
              <tbody>
                {open.map((x) => (
                  <tr key={x.id}>
                    <td>{x.auction_title}<div className="small muted">{x.buyer_name} bought from {x.seller_name}</div></td>
                    <td>{x.reason}</td>
                    <td>{formatMoney(x.amount_cents)}</td>
                    <td>{x.seller_response ? "Yes" : <span className="muted">Not yet</span>}</td>
                    <td>{x.buyer_reports > 2 ? <span className="pill err">{x.buyer_reports}</span> : x.buyer_reports}</td>
                    <td className="small">{dateTime(x.created_at)}</td>
                    <td><Link className="btn" href={`/orders/${x.order_id}`}>Review</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2>Waiting for payment</h2>
        <p className="small muted" style={{ marginTop: -6 }}>Record a payment here only if the winner paid into Bidwell&apos;s account outside the site.</p>
        <div className="card table-wrap">
          {unpaid.length === 0 ? <div className="empty-state">Nothing waiting.</div> : (
            <table className="list">
              <thead><tr><th>Order</th><th>Winner</th><th>Amount</th><th>Record offline payment</th></tr></thead>
              <tbody>
                {unpaid.map((o) => (
                  <tr key={o.id}>
                    <td><Link href={`/orders/${o.id}`}>{o.auction_title}</Link></td>
                    <td>{o.buyer_name}<div className="small muted">{o.buyer_email}</div></td>
                    <td>{formatMoney(o.amount_cents)}</td>
                    <td style={{ minWidth: 260 }}><AdminMarkPaidForm orderId={o.id} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2>Held in escrow</h2>
        <div className="card table-wrap">
          {held.length === 0 ? <div className="empty-state">No money held right now.</div> : (
            <table className="list">
              <thead><tr><th>Order</th><th>Amount</th><th>Stage</th><th>Releases</th></tr></thead>
              <tbody>
                {held.map((o) => (
                  <tr key={o.id}>
                    <td><Link href={`/orders/${o.id}`}>{o.auction_title}</Link><div className="small muted">{o.buyer_name} → {o.seller_name}</div></td>
                    <td>{formatMoney(o.amount_cents)}</td>
                    <td className="small">{ORDER_LABEL[o.status]}</td>
                    <td className="small">{o.escrow_status === "frozen" ? <span className="pill err">Frozen</span> : o.release_at ? <Countdown endsAt={o.release_at} /> : <span className="muted">After delivery</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2>Payouts to sellers</h2>
        <div className="card table-wrap">
          {payouts.length === 0 ? <div className="empty-state">No payouts yet.</div> : (
            <table className="list">
              <thead><tr><th>Seller</th><th>Order</th><th>Paid</th><th>Fee</th><th>Delivery</th><th>Payout</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {payouts.map((p) => (
                  <tr key={p.id}>
                    <td>{p.seller_name}</td>
                    <td><Link href={`/orders/${p.order_id}`}>{p.auction_title}</Link></td>
                    <td>{formatMoney(p.gross_cents)}</td>
                    <td>{formatMoney(p.fee_cents)}</td>
                    <td>{formatMoney(p.delivery_fee_cents)}</td>
                    <td><strong>{formatMoney(p.amount_cents)}</strong></td>
                    <td><span className={`pill ${PILL[p.status]}`}>{WORD[p.status]}</span>{p.failure_reason && <div className="small muted">{p.failure_reason}</div>}</td>
                    <td>{p.status === "failed" && <AdminButton op="retry_payout" id={p.id}>Retry</AdminButton>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2>Refunds to buyers</h2>
        <div className="card table-wrap">
          {refunds.length === 0 ? <div className="empty-state">No refunds.</div> : (
            <table className="list">
              <thead><tr><th>Buyer</th><th>Order</th><th>Amount</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {refunds.map((r) => (
                  <tr key={r.id}>
                    <td>{r.buyer_name}</td>
                    <td><Link href={`/orders/${r.order_id}`}>{r.auction_title}</Link></td>
                    <td>{formatMoney(r.amount_cents)}</td>
                    <td><span className={`pill ${PILL[r.status]}`}>{WORD[r.status]}</span>{r.failure_reason && <div className="small muted">{r.failure_reason}</div>}</td>
                    <td className="row">
                      {r.status === "failed" && <AdminButton op="retry_refund" id={r.id}>Retry</AdminButton>}
                      {["failed", "manual"].includes(r.status) && <AdminButton op="refund_done" id={r.id}>Mark refunded by hand</AdminButton>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2>ID checks {idChecks.length > 0 && <span className="pill err">{idChecks.length} waiting</span>}</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Members can&apos;t bid or sell until you approve their ID. Check the name and date of birth match the ID, the ID looks genuine,
          and the face in the selfie matches the ID photo.
        </p>
        {idChecks.length === 0 ? (
          <div className="card empty-state">No ID checks waiting.</div>
        ) : (
          idChecks.map((c) => (
            <div key={c.id} className="card pad stack" style={{ marginBottom: 12 }}>
              <div className="spread">
                <strong>{c.user_name} <span className="muted small">· {c.user_email} · {c.user_phone ?? "no phone"}</span></strong>
                <span className="small muted">Sent {dateTime(c.created_at)}</span>
              </div>
              <table className="list">
                <tbody>
                  <tr><th>ID</th><td>{DOC_TYPES.find((t) => t.value === c.doc_type)?.label} · <strong>{c.doc_number}</strong></td></tr>
                  <tr><th>Name on ID</th><td>{c.full_name}{c.full_name.toLowerCase() !== c.user_name.toLowerCase() && <span className="pill accent" style={{ marginLeft: 8 }}>Differs from account name</span>}</td></tr>
                  <tr><th>Date of birth</th><td>{c.date_of_birth}</td></tr>
                </tbody>
              </table>
              {c.same_number_elsewhere > 0 && <div className="msg err">This ID number was also used by {c.same_number_elsewhere} other account(s).</div>}
              <div className="row">{photo(c.front_path, "Front of ID")}{photo(c.back_path, "Back of ID")}{photo(c.selfie_path, "Selfie with ID")}</div>
              <ReviewIdForm checkId={c.id} />
            </div>
          ))
        )}
        {idDone.length > 0 && (
          <details className="card pad" style={{ marginTop: 12 }}>
            <summary className="small"><strong>Recent decisions</strong></summary>
            <div className="table-wrap">
              <table className="list">
                <tbody>
                  {idDone.map((c) => (
                    <tr key={c.id}>
                      <td>{c.user_name}</td>
                      <td className="small muted">{DOC_TYPES.find((t) => t.value === c.doc_type)?.label} {c.doc_number}</td>
                      <td><span className={`pill ${c.status === "approved" ? "ok" : "err"}`}>{c.status === "approved" ? "Approved" : "Rejected"}</span></td>
                      <td className="small">{c.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>

      <section>
        <h2>Account warnings</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Linked accounts can&apos;t bid on each other&apos;s listings. These lists are flags to look into, not proof. Members with{" "}
          {MAX_STRIKES} strikes can&apos;t bid or sell.
        </p>
        <div className="card pad stack">
          <strong>Linked accounts that traded with each other</strong>
          {linked.length === 0 ? <span className="muted small">None.</span> : (
            <table className="list"><tbody>
              {linked.map((l, i) => <tr key={i}><td>{l.a_name} (bidder or buyer)</td><td>{l.b_name} (seller)</td><td className="small">{l.reason}</td></tr>)}
            </tbody></table>
          )}
          <strong>Bidders who mostly bid on one seller and rarely win</strong>
          {loyal.length === 0 ? <span className="muted small">None.</span> : (
            <table className="list"><tbody>
              {loyal.map((l, i) => <tr key={i}><td>{l.bidder_name}</td><td>on {l.seller_name}&apos;s items</td><td className="small">{l.auctions} auctions ({Math.round(l.share * 100)}% of their bidding), {l.wins} won</td></tr>)}
            </tbody></table>
          )}
          <strong>Members with strikes</strong>
          {struck.length === 0 ? <span className="muted small">None.</span> : (
            <table className="list"><tbody>
              {struck.map((u) => (
                <tr key={u.id}>
                  <td>{u.name} <span className="small muted">{u.email}</span></td>
                  <td>{u.strikes >= MAX_STRIKES ? <span className="pill err">{u.strikes} · blocked</span> : u.strikes}</td>
                  <td><AdminButton op="clear_strikes" id={u.id}>Clear strikes</AdminButton></td>
                </tr>
              ))}
            </tbody></table>
          )}
        </div>
      </section>

      <section>
        <h2>Delivery prices</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          What the winner pays for delivery, by item size and distance from the seller&apos;s collection point. A return after 3 failed
          deliveries costs the same. These are starting placeholders: set your real prices here.
        </p>
        <div className="card pad">
          <DeliveryRatesForm sizes={SIZES} bands={BANDS} rates={deliveryRates(d)} currency={CURRENCY} />
        </div>
      </section>

      <section>
        <h2>Delivery partners</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Riders sign up for a normal account first, then you add them here. They get a Deliveries page to confirm handovers.
          Items that sold for more than {formatMoney(Math.round(insuredCourierAbove() * 100))} can only go with a partner marked as a
          registered, insured courier company.
        </p>
        <div className="card pad" style={{ display: "grid", gap: 12 }}>
          {partners.length > 0 && (
            <div className="table-wrap">
              <table className="list">
                <tbody>
                  {partners.map((p) => (
                    <tr key={p.id}><td><strong>{p.company}</strong>{p.insured ? <> <span className="pill ok">Insured company</span></> : null}</td><td>{p.name}</td><td className="muted">{p.email}</td><td><RemovePartnerButton id={p.id} /></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <AddPartnerForm />
        </div>
      </section>

      <section>
        <h2>Rider pay owed {owedRiders.length > 0 && <span className="pill">{owedRiders.length}</span>}</h2>
        <p className="small muted" style={{ marginTop: -6 }}>
          Riders earn {riderSharePercent()}% of the delivery fee per confirmed delivery or return and{" "}
          {formatMoney(Math.round(failedAttemptPay() * 100))} per accepted failed attempt. Damage on the way is taken off. Pay them (for
          example by mobile money), then mark it paid here.
        </p>
        {owedRiders.length === 0 ? (
          <div className="card empty-state">No rider pay owed.</div>
        ) : (
          <div className="card table-wrap">
            <table className="list">
              <thead><tr><th>Partner</th><th>Phone</th><th>Items</th><th className="num">Owed</th><th></th></tr></thead>
              <tbody>
                {owedRiders.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.company ?? r.name}</strong> <span className="muted small">{r.name}</span></td>
                    <td className="small">{r.phone ?? "—"}</td>
                    <td className="small">{r.items}</td>
                    <td className={`num ${r.owed_cents < 0 ? "err" : ""}`}>{r.owed_cents < 0 ? `owes ${formatMoney(-r.owed_cents)}` : formatMoney(r.owed_cents)}</td>
                    <td>{r.owed_cents > 0 && <RiderPaidButton id={r.id} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {closed.length > 0 && (
        <section>
          <h2>Recently resolved reports</h2>
          <div className="card table-wrap">
            <table className="list">
              <thead><tr><th>Order</th><th>Problem</th><th>Decision</th><th>Resolved</th></tr></thead>
              <tbody>
                {closed.map((x) => (
                  <tr key={x.id}>
                    <td><Link href={`/orders/${x.order_id}`}>{x.auction_title}</Link></td>
                    <td>{x.reason}</td>
                    <td>{x.status === "refunded" ? "Refunded winner" : x.status === "released" ? "Paid seller" : "Order continued"}<div className="small muted">{x.admin_note}</div></td>
                    <td className="small">{x.resolved_at && dateTime(x.resolved_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
