import Link from "next/link";
import { notFound } from "next/navigation";
import { db, moveMoney, requireUser } from "@/lib/server.ts";
import { awaitingReturnReview, deliveryAttempts, getOrder, listDeliveryPartners, needsInsuredCourier, MAX_DELIVERY_ATTEMPTS, orderEvents } from "@/lib/auctions.ts";
import { formatMoney, CURRENCY } from "@/lib/money.ts";
import { ORDER_LABEL, ORDER_STEPS, dateTime } from "@/lib/format.ts";
import {
  DISPUTE_REASONS,
  disputeReturnSplit,
  canDispute,
  disputesForOrder,
  disputePhotos,
  failedDeliverySplit,
  feePercent,
  saleSplit,
  getPayoutAccount,
  getPayoutForOrder,
  getRefundForOrder,
} from "@/lib/escrow.ts";
import { availableProviders } from "@/lib/payments/index.ts";
import {
  AcceptForm,
  AddressForm,
  AdminDeliveryForm,
  AdminMarkPaidForm,
  AssignCourierForm,
  DeclineOfferForm,
  DisputeForm,
  ReadyForm,
  ReviewDeliveryForm,
  PayForm,
  ResolveForm,
  RespondForm,
} from "@/components/OrderForms.tsx";
import Countdown from "@/components/Countdown.tsx";
import { checkHoursFor, feeBase, hoursText } from "@/lib/rules.ts";

export const dynamic = "force-dynamic";

const PAYMENT_MSG: Record<string, { ok: boolean; text: string }> = {
  paid: { ok: true, text: "Payment received. Bidwell is holding it until you have your item." },
  already_paid: { ok: true, text: "This order is already paid." },
  failed: { ok: false, text: "The payment didn't go through. You can try again." },
  mismatch: { ok: false, text: "The amount paid didn't match the order. Contact support before trying again." },
  pending: { ok: false, text: "We haven't had confirmation of your payment yet. Refresh in a minute." },
};

const PAYOUT_LABEL: Record<string, string> = {
  waiting_details: "Waiting for the seller's payout details",
  pending: "Queued",
  processing: "On its way",
  paid: "Paid out",
  failed: "Failed, Bidwell will retry",
};

export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ payment?: string }>;
}) {
  const { id } = await params;
  const paymentMsg = PAYMENT_MSG[(await searchParams).payment ?? ""];
  const me = await requireUser(`/orders/${id}`);
  const d = db();
  await moveMoney();
  const o = getOrder(d, Number(id));
  // Only the buyer, the seller and Bidwell admins can see an order.
  if (!o || (o.buyer_id !== me.id && o.seller_id !== me.id && !me.isAdmin)) notFound();
  const isBuyer = o.buyer_id === me.id;
  const isSeller = o.seller_id === me.id;
  const providers = availableProviders(CURRENCY).map((p) => ({ id: p.id, label: p.label }));
  const events = orderEvents(d, o.id);
  const disputes = disputesForOrder(d, o.id);
  const openDispute = disputes.find((x) => x.status === "open");
  const payout = getPayoutForOrder(d, o.id);
  const refund = getRefundForOrder(d, o.id);
  const split = saleSplit(o);
  const failSplit = failedDeliverySplit(o);
  const attempts = deliveryAttempts(d, o.id);
  const flow = o.status === "completed" ? 5 : ORDER_STEPS.findIndex((s) => s.key === o.status);
  const stepIdx = o.status === "disputed" && openDispute ? ORDER_STEPS.findIndex((s) => s.key === openDispute.prev_status) : flow;
  const releaseWindowOpen = o.status === "delivered" && o.release_at != null;
  const checkWindow = `${hoursText(checkHoursFor(o.auction_category))} of daytime`;
  const partners = listDeliveryPartners(d)
    .filter((p) => p.id !== o.buyer_id && p.id !== o.seller_id && (p.insured || !needsInsuredCourier(o)))
    .map((p) => ({ id: p.id, label: `${p.company ? `${p.company} (${p.name})` : p.name}${p.insured ? " · insured" : ""}` }));
  const returnReview = me.isAdmin && awaitingReturnReview(d, o);
  const firstName = (n: string) => n.trim().split(/\s+/)[0];
  const feeOf = feeBase() === "total" ? "the total" : "the winning bid";

  return (
    <div style={{ maxWidth: 760, margin: "0 auto", display: "grid", gap: 18 }}>
      <div>
        <Link href={`/auctions/${o.auction_id}`} className="small muted">← Back to the auction</Link>
        <h1 style={{ marginTop: 8 }}>{o.auction_title}</h1>
        <div className="row muted small">
          <span>Order #{o.id}</span>·<span>Won for <strong style={{ color: "var(--text)" }}>{formatMoney(o.amount_cents)}</strong></span>·
          <span>
            {isBuyer
              ? `Seller: ${firstName(o.seller_name)}`
              : me.isAdmin
                ? `Winner: ${o.buyer_name} (${o.buyer_email})`
                : `Winner: ${firstName(o.buyer_name)}`}
          </span>
          {me.isAdmin && !isBuyer && !isSeller && <span className="pill accent">Admin view · Seller: {o.seller_name}</span>}
        </div>
      </div>

      {paymentMsg && <div className={`msg ${paymentMsg.ok ? "ok" : "err"}`}>{paymentMsg.text}</div>}

      <div className="card pad">
        <div className="spread">
          <strong>{ORDER_LABEL[o.status]}</strong>
          <EscrowPill status={o.escrow_status} />
        </div>
        {o.status !== "refunded" && (
          <div className="steps">
            {ORDER_STEPS.map((s, i) => (
              <div key={s.key} className={`s ${i < stepIdx ? "done" : i === stepIdx ? (o.status === "disputed" ? "hold" : "now") : ""}`}>
                {s.label}
              </div>
            ))}
            <div className={`s ${o.status === "completed" ? "done" : ""}`}>Seller paid</div>
          </div>
        )}
      </div>

      {/* Escrow explainer for whichever side is looking */}
      {["held", "frozen"].includes(o.escrow_status) && (
        <div className="card pad escrow">
          <strong>{formatMoney(o.total_cents)} is held by Bidwell</strong>
          {o.escrow_status === "frozen" ? (
            <p>Payment is frozen while Bidwell reviews the reported problem. Nobody can move it until a decision is made.</p>
          ) : releaseWindowOpen ? (
            <p>
              Delivered. The seller is paid automatically in <Countdown endsAt={o.release_at!} refreshOnEnd /> ({dateTime(o.release_at!)})
              unless the winner reports a problem first, or straight away if the winner accepts the item.
            </p>
          ) : isBuyer ? (
            <p>
              The seller doesn&apos;t get your money until our delivery partner confirms delivery. You then have{" "}
              {checkWindow} to check the item and accept it or report a problem.{" "}
              <Link href="/how-it-works#escrow">How escrow works</Link>
            </p>
          ) : (
            <p>
              You&apos;ll be paid {formatMoney(split.seller)} (after the {formatMoney(split.fee)} Bidwell fee and{" "}
              {formatMoney(split.delivery)} delivery) once the delivery partner confirms delivery and the winner
              accepts the item, or after {checkWindow} from delivery if they don&apos;t report a problem.{" "}
              <Link href="/how-it-works#payouts">How payouts work</Link>
            </p>
          )}
        </div>
      )}

      {/* What the current person needs to do next */}
      {isBuyer && ["awaiting_address", "awaiting_payment"].includes(o.status) && o.pay_by && (
        <div className={`msg ${o.offer_round ? "note" : "err"}`}>
          {o.offer_round
            ? "The winner didn't pay, so this item is offered to you at your own highest bid. "
            : ""}
          Add your address and pay within <Countdown endsAt={o.pay_by} refreshOnEnd /> ({dateTime(o.pay_by)}).{" "}
          {o.offer_round ? "If you don't, the order is cancelled with no penalty." : "If you don't, you get a strike and the item goes to the next bidder."}{" "}
          <Link href="/how-it-works#winning">Why</Link>
          {o.offer_round === 1 && <div style={{ marginTop: 8 }}><DeclineOfferForm orderId={o.id} /></div>}
        </div>
      )}
      {isBuyer && o.status === "awaiting_address" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Where should we ship it?</h2>
          <AddressForm order={o} />
        </div>
      )}
      {isBuyer && o.status === "awaiting_payment" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Next: pay {formatMoney(o.total_cents)}</h2>
          <p className="small muted" style={{ marginTop: 0 }}>
            {formatMoney(o.amount_cents)} winning bid + {formatMoney(o.delivery_fee_cents)} delivery. You pay Bidwell, and we hold it until
            you have your item.
          </p>
          {providers.length > 0 ? (
            <PayForm orderId={o.id} providers={providers} />
          ) : (
            <p className="muted" style={{ marginTop: 0 }}>
              Online payment isn&apos;t switched on yet. Pay Bidwell using the details support sends you; we&apos;ll confirm it here.
            </p>
          )}
        </div>
      )}
      {isBuyer && o.status === "shipped" && (
        <div className="card pad" style={{ display: "grid", gap: 8 }}>
          <h2 style={{ margin: 0 }}>Your item is on its way</h2>
          <p style={{ margin: 0 }}>
            With <strong>{o.carrier}</strong>
            {o.tracking_number && <> · Tracking number <strong>{o.tracking_number}</strong></>}
          </p>
          <div className="small muted">Your delivery code</div>
          <div className="delivery-code">{o.delivery_code}</div>
          <p className="small muted" style={{ margin: 0 }}>
            Give this code to the delivery partner only when you have the parcel in your hands. If you can&apos;t, you can sign for it
            instead. Don&apos;t share it with anyone else.
          </p>
        </div>
      )}
      {isBuyer && o.status === "delivered" && o.escrow_status === "held" && (
        <div className="card pad" style={{ display: "grid", gap: 8 }}>
          <h2 style={{ margin: 0 }}>Check your item</h2>
          {o.release_at ? (
            <p style={{ margin: 0 }}>
              If it&apos;s in good condition and as described, accept it and the seller is paid now. If something is wrong, report a
              problem below before <strong>{dateTime(o.release_at)}</strong>. If you do neither, the seller is paid then.
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              The rider confirmed this delivery with a signature, so Bidwell is checking their proof before the check period starts.
              <strong> If you didn&apos;t receive the item, report a problem below now.</strong>
            </p>
          )}
          <p className="small muted" style={{ margin: 0 }}>
            Take your time. Never accept the item just because the rider asks you to: riders don&apos;t need you to accept anything.
          </p>
          <AcceptForm orderId={o.id} />
        </div>
      )}
      {isSeller && o.status === "awaiting_address" && <div className="card pad muted">Waiting for the winner to add their shipping address.</div>}
      {isSeller && o.status === "awaiting_payment" && <div className="card pad muted">Waiting for the winner to pay. Don&apos;t ship until this order shows as paid.</div>}
      {isSeller && o.status === "paid" && (
        <div className="card pad" style={{ display: "grid", gap: 8 }}>
          <h2 style={{ margin: 0 }}>Get the item ready</h2>
          {o.ready_at ? (
            <p style={{ margin: 0 }}>Thanks. Bidwell is assigning a delivery partner to collect it. Only hand it to the partner named here.</p>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                Pack the item and tell us it&apos;s ready. Bidwell assigns the delivery partner who collects it.
                {o.ship_by && (
                  <>
                    {" "}Do this within <Countdown endsAt={o.ship_by} refreshOnEnd /> ({dateTime(o.ship_by)}), or the winner is refunded and
                    you get a strike.
                  </>
                )}
              </p>
              <ReadyForm orderId={o.id} />
            </>
          )}
        </div>
      )}
      {me.isAdmin && o.status === "paid" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Admin: assign a delivery partner</h2>
          <p className="small muted" style={{ marginTop: 0 }}>
            {o.ready_at ? `Seller marked it ready ${dateTime(o.ready_at)}.` : "The seller hasn't marked it ready yet."} The partner can&apos;t
            be the buyer or the seller.
          </p>
          <AssignCourierForm orderId={o.id} partners={partners} />
        </div>
      )}
      {me.isAdmin && o.status === "delivered" && o.delivery_review === "pending" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Admin: check this signature delivery</h2>
          <p className="small muted" style={{ marginTop: 0 }}>
            The rider used a signature, not the winner&apos;s code. Look at the photo and signature below. Call the winner if unsure. The
            seller can&apos;t be paid until you approve.
          </p>
          <ReviewDeliveryForm orderId={o.id} kind="signature" />
        </div>
      )}
      {returnReview && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Admin: check the failed attempts</h2>
          <p className="small muted" style={{ marginTop: 0 }}>
            Look at each photo, time and location below. Call the winner if unsure. Approving sends the item back to the seller at the
            winner&apos;s cost.
          </p>
          <ReviewDeliveryForm orderId={o.id} kind="attempts" />
        </div>
      )}
      {isSeller && o.status === "shipped" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Shipped</h2>
          <p style={{ margin: 0 }}>
            Sent with <strong>{o.carrier}</strong>
            {o.tracking_number && <> · Tracking number <strong>{o.tracking_number}</strong></>}. Waiting for the delivery partner to
            confirm delivery.
          </p>
        </div>
      )}
      {me.isAdmin && o.status === "shipped" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Admin: confirm delivery by hand</h2>
          <p className="small muted" style={{ marginTop: 0 }}>
            Only when the partner can&apos;t confirm in the app but has proof. Code: <strong>{o.delivery_code}</strong>
            {o.delivery_code_attempts > 0 && <> · {o.delivery_code_attempts} wrong code attempts</>}
          </p>
          <AdminDeliveryForm orderId={o.id} />
        </div>
      )}
      {me.isAdmin && o.status === "awaiting_payment" && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Admin: record an offline payment</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Only if the winner paid into Bidwell&apos;s own account. The money is then held in escrow.</p>
          <AdminMarkPaidForm orderId={o.id} />
        </div>
      )}

      {o.status === "returning" && (
        <div className="card pad dispute open">
          <h2 style={{ margin: 0 }}>{o.return_kind === "dispute" ? "Going back to the seller after your report" : `Delivery failed ${MAX_DELIVERY_ATTEMPTS} times`}</h2>
          {o.return_kind === "dispute" && (isBuyer || isSeller || me.isAdmin) && (() => {
            const r = disputeReturnSplit(o);
            return (
              <p>
                {isBuyer ? "A delivery partner will collect the item from you. " : ""}Once the seller has it back the winner is refunded{" "}
                <strong>{formatMoney(r.refund)}</strong>
                {r.buyerPays ? <> ({formatMoney(r.buyerPays)} of the {formatMoney(o.return_fee_cents)} return trip is taken off)</> : " in full"}.
                {r.sellerPays > 0 && <> The seller pays {formatMoney(r.sellerPays)} for the return trip, taken from their next payout.</>}
              </p>
            );
          })()}
          {isBuyer && o.return_kind !== "dispute" && (
            <p>
              The item is going back to the seller at your cost. Once it&apos;s returned you&apos;ll be refunded{" "}
              <strong>{formatMoney(failSplit.refund)}</strong>: the {formatMoney(failSplit.total)} you paid, less the{" "}
              {formatMoney(failSplit.fee)} Bidwell fee, {formatMoney(failSplit.delivery)} delivery and {formatMoney(failSplit.returnFee)} return.
              If the partner never actually came, report a problem below.
            </p>
          )}
          {(isSeller || me.isAdmin) && (
            <>
              <p>{o.carrier} is bringing the item back. Give them this return code only when you have it in your hands:</p>
              <div className="delivery-code">{o.return_code}</div>
            </>
          )}
        </div>
      )}

      {attempts.length > 0 && (
        <div className="card pad" style={{ display: "grid", gap: 12 }}>
          <h2 style={{ margin: 0 }}>Failed delivery attempts ({attempts.filter((t) => !t.voided).length} of {MAX_DELIVERY_ATTEMPTS})</h2>
          {attempts.map((t) => (
            <div key={t.id} className="attempt">
              <a href={`/api/proofs/${t.photo_path}`} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/proofs/${t.photo_path}`} alt={`Photo from attempt ${t.attempt_no}`} />
              </a>
              <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
                <strong>Attempt {t.attempt_no} · {dateTime(t.created_at)}{t.voided ? " · not accepted by Bidwell" : ""}</strong>
                <span>{t.note}</span>
                <span className="small muted">
                  {t.lat != null && t.lng != null ? (
                    <a href={`https://www.google.com/maps?q=${t.lat},${t.lng}`} target="_blank" rel="noreferrer">
                      Location {t.lat.toFixed(5)}, {t.lng.toFixed(5)}
                    </a>
                  ) : (
                    "No location shared by the phone"
                  )}
                  {t.accuracy_m != null && <> (within {Math.round(t.accuracy_m)} m)</>}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Disputes */}
      {disputes.map((x) => (
        <div key={x.id} className={`card pad dispute ${x.status === "open" ? "open" : ""}`}>
          <div className="spread">
            <h2 style={{ margin: 0 }}>Reported problem: {x.reason}</h2>
            <span className={`pill ${x.status === "open" ? "err" : "ok"}`}>
              {x.status === "open" ? "Under review" : x.status === "refunded" ? "Refunded" : x.status === "released" ? "Seller paid" : "Order continued"}
            </span>
          </div>
          <div className="small muted">Reported {dateTime(x.created_at)}</div>
          <p className="pre">{x.details}</p>
          <DisputePhotos photos={disputePhotos(d, x.id)} />
          {x.seller_response && (
            <div className="quote"><div className="small muted">Seller&apos;s response</div><p className="pre">{x.seller_response}</p></div>
          )}
          {x.admin_note && (
            <div className="quote"><div className="small muted">Bidwell&apos;s decision · {x.resolved_at && dateTime(x.resolved_at)}</div><p className="pre">{x.admin_note}</p></div>
          )}
          {x.status === "open" && isSeller && !x.seller_response && <RespondForm orderId={o.id} disputeId={x.id} />}
          {x.status === "open" && isBuyer && <p className="small muted">Bidwell will look at both sides and decide. The money stays frozen until then.</p>}
          {x.status === "open" && me.isAdmin && (
            <div style={{ marginTop: 12 }}>
              <ResolveForm orderId={o.id} disputeId={x.id} canResume canReturn={!!o.delivered_at} canDamage={!!(o.delivered_at && o.pickup_photo && o.courier_id)} partners={partners} />
            </div>
          )}
        </div>
      ))}

      {isBuyer && canDispute(o) && (
        <details className="card pad">
          <summary><strong>Something wrong with this order?</strong> <span className="muted small">Report a problem</span></summary>
          <p className="small muted" style={{ margin: "12px 0 0" }}>
            Auction sales are final, so changing your mind isn&apos;t a reason to report. Report it if the item didn&apos;t arrive, isn&apos;t as
            described, is faulty or damaged, or is the wrong item. <Link href="/how-it-works#problems">How reports work</Link>
          </p>
          <div style={{ marginTop: 12 }}><DisputeForm orderId={o.id} reasons={DISPUTE_REASONS} /></div>
        </details>
      )}

      {o.status === "completed" && (
        <div className="card pad msg ok">
          Order complete. {isSeller || me.isAdmin
            ? <>Payout of {formatMoney(payout?.amount_cents ?? 0)}: {PAYOUT_LABEL[payout?.status ?? "pending"]}.
                {isSeller && payout?.status === "waiting_details" && <> <Link href="/account/payouts">Add your payout details</Link>.</>}</>
            : "Thanks for buying on Bidwell."}
        </div>
      )}
      {o.status === "refunded" && refund && (
        <div className="card pad msg ok">
          {formatMoney(refund.amount_cents)} {refund.status === "processed" ? "has been refunded" : "is being refunded"} to the winner.
        </div>
      )}
      {isSeller && !getPayoutAccount(d, me.id) && ["paid", "shipped", "delivered"].includes(o.status) && (
        <div className="msg err">Add your <Link href="/account/payouts">payout details</Link> so we can pay you when this order completes.</div>
      )}

      {o.delivery_method && (
        <div className="card pad" style={{ display: "grid", gap: 6 }}>
          <h2 style={{ margin: 0 }}>Proof of delivery</h2>
          <div>
            {o.delivery_method === "code" && <>Delivery code given by <strong>{o.delivery_recipient}</strong></>}
            {o.delivery_method === "signature" && <>Signed for by <strong>{o.delivery_recipient}</strong></>}
            {o.delivery_method === "admin" && <>Confirmed by Bidwell: {o.delivery_recipient}</>}
            {o.delivered_at && <span className="muted"> · {dateTime(o.delivered_at)} · {o.carrier}</span>}
          </div>
          <div className="row" style={{ alignItems: "flex-start" }}>
            {o.pickup_photo && (
              <a href={`/api/proofs/${o.pickup_photo}`} target="_blank" rel="noreferrer" className="small muted">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/proofs/${o.pickup_photo}`} alt="Photo at pickup" className="kyc" />
                <div>At pickup{o.picked_up_at ? `, ${dateTime(o.picked_up_at)}` : ""}</div>
              </a>
            )}
            {o.delivery_photo && (
              <a href={`/api/proofs/${o.delivery_photo}`} target="_blank" rel="noreferrer" className="small muted">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/proofs/${o.delivery_photo}`} alt="Handover photo" className="kyc" />
                <div>At handover</div>
              </a>
            )}
          </div>
          {o.delivery_signature && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={o.delivery_signature} alt={`Signature of ${o.delivery_recipient}`} className="sigimg" />
          )}
        </div>
      )}

      <div className="card pad">
        <h2 style={{ marginTop: 0 }}>Payment breakdown</h2>
        <table className="list">
          <tbody>
            <tr><td>Winning bid</td><td className="num">{formatMoney(o.amount_cents)}</td></tr>
            <tr><td>Delivery</td><td className="num">{formatMoney(o.delivery_fee_cents)}</td></tr>
            <tr><th>Total paid by the winner</th><th className="num">{formatMoney(o.total_cents)}</th></tr>
            {(isSeller || me.isAdmin) && !["returning", "returned", "refunded"].includes(o.status) && (
              <>
                <tr><td>Bidwell fee ({feePercent()}% of {feeOf})</td><td className="num">−{formatMoney(split.fee)}</td></tr>
                <tr><td>Delivery, paid to the partner</td><td className="num">−{formatMoney(split.delivery)}</td></tr>
                <tr><th>Seller receives</th><th className="num">{formatMoney(split.seller)}</th></tr>
              </>
            )}
            {o.return_kind !== "dispute" && (["returning", "returned"].includes(o.status) || (o.status === "refunded" && o.returned_at)) ? (
              <>
                <tr><td>Bidwell fee ({feePercent()}% of {feeOf})</td><td className="num">−{formatMoney(failSplit.fee)}</td></tr>
                <tr><td>Delivery</td><td className="num">−{formatMoney(failSplit.delivery)}</td></tr>
                <tr><td>Return to seller</td><td className="num">−{formatMoney(failSplit.returnFee)}</td></tr>
                <tr><th>Refunded to the winner</th><th className="num">{formatMoney(failSplit.refund)}</th></tr>
              </>
            ) : null}
          </tbody>
        </table>
      </div>

      {o.ship_line1 && isSeller && !me.isAdmin && (
        <div className="card pad small muted">Delivering to {o.ship_city}, {o.ship_region}. Bidwell&apos;s partner has the full address.</div>
      )}
      {o.ship_line1 && (isBuyer || me.isAdmin) && (
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>Shipping address</h2>
          <address style={{ fontStyle: "normal" }}>
            {o.ship_name}<br />
            {o.ship_line1}<br />
            {o.ship_line2 && <>{o.ship_line2}<br /></>}
            {o.ship_city}, {o.ship_region} {o.ship_postal}<br />
            {o.ship_country}<br />
            {o.ship_phone}
          </address>
          {isBuyer && o.status === "awaiting_payment" && (
            <details style={{ marginTop: 12 }}>
              <summary className="small muted" style={{ cursor: "pointer" }}>Change address</summary>
              <div style={{ marginTop: 12 }}><AddressForm order={o} /></div>
            </details>
          )}
        </div>
      )}

      <div className="card pad">
        <h2 style={{ marginTop: 0 }}>History</h2>
        <div className="table-wrap">
          <table className="list">
            <tbody>
              {events.map((e, i) => (
                <tr key={i}>
                  <td className="muted" style={{ whiteSpace: "nowrap" }}>{dateTime(e.created_at)}</td>
                  <td>{e.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function DisputePhotos({ photos }: { photos: { id: number; path: string }[] }) {
  if (photos.length === 0) return null;
  return (
    <div className="row">
      {photos.map((p) => (
        <a key={p.id} href={`/api/proofs/${p.path}`} target="_blank" rel="noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/proofs/${p.path}`} alt="Photo sent with the report" className="kyc" />
        </a>
      ))}
    </div>
  );
}

function EscrowPill({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    held: ["accent", "Held in escrow"],
    frozen: ["err", "Frozen: under review"],
    released: ["ok", "Released to seller"],
    refunded: ["ok", "Refunded"],
  };
  const m = map[status];
  return m ? <span className={`pill ${m[0]}`}>{m[1]}</span> : null;
}
