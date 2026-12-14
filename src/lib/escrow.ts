/**
 * Escrow: Bidwell holds every payment until the buyer has the item and a dispute window has
 * passed, then pays the seller (minus any platform fee). If the buyer reports a problem, the
 * money is frozen until a Bidwell admin decides to refund the buyer, pay the seller, or let the
 * order carry on.
 *
 * Money only moves through the provider in processPayouts()/processRefunds(), which are safe to
 * run repeatedly. Everything else here is bookkeeping in one SQLite transaction.
 */
import type { DatabaseSync } from "./db.ts";
import crypto from "node:crypto";
import { tx } from "./db.ts";
import {
  AuctionError,
  cancelReleaseReminder,
  getOrder,
  payByFrom,
  requireOrder,
  setStatus,
  startReturn,
  type Order,
  type OrderStatus,
} from "./auctions.ts";
import { notify, notifyPhone } from "./notify.ts";
import { formatMoney } from "./money.ts";
import type { PaymentProvider } from "./payments/types.ts";
import { chargeDamage } from "./riders.ts";
import { feeBase, feePercent, hoursText, MAX_DELIVERY_ATTEMPTS, MAX_STRIKES, paymentDeadlineHours, PAYOUT_HOLD_HOURS, releaseTimeFor } from "./rules.ts";


export { feePercent } from "./rules.ts";

export function feeFor(amountCents: number): number {
  return Math.round((amountCents * feePercent()) / 100);
}

export const DISPUTE_REASONS = [
  "Item not received",
  "Item not as described",
  "Item arrived damaged",
  "Wrong item sent",
  "Other",
];

export type Dispute = {
  id: number;
  order_id: number;
  opened_by: number;
  reason: string;
  details: string;
  prev_status: OrderStatus;
  seller_response: string | null;
  status: "open" | "refunded" | "released" | "resumed";
  admin_note: string | null;
  resolved_by: number | null;
  created_at: number;
  resolved_at: number | null;
};

export type Payout = {
  id: number;
  order_id: number;
  seller_id: number;
  gross_cents: number;
  fee_cents: number;
  delivery_fee_cents: number;
  amount_cents: number;
  currency: string;
  status: "waiting_details" | "pending" | "processing" | "paid" | "failed";
  reference: string;
  provider: string | null;
  provider_ref: string | null;
  failure_reason: string | null;
  attempts: number;
  created_at: number;
  updated_at: number;
};

export type Refund = {
  id: number;
  order_id: number;
  payment_reference: string | null;
  provider: string | null;
  amount_cents: number;
  currency: string;
  status: "pending" | "processing" | "processed" | "failed" | "manual";
  provider_ref: string | null;
  failure_reason: string | null;
  created_at: number;
  updated_at: number;
};

export type PayoutAccount = {
  user_id: number;
  method: "bank" | "mobile_money";
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  recipient_code: string | null;
  updated_at: number;
  hold_until: number | null;
};

function event(db: DatabaseSync, orderId: number, status: string, note: string, now: number) {
  db.prepare(`INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)`).run(orderId, status, note, now);
}

/* --------------------------------- Disputes -------------------------------- */

/**
 * After the delivery partner confirms delivery, the winner says the item is as expected. That
 * ends the dispute window early and releases the money to the seller straight away.
 */
export function acceptItem(db: DatabaseSync, orderId: number, userId: number, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.buyer_id !== userId) throw new AuctionError("Only the winner can accept the item.");
  if (o.status !== "delivered" || o.escrow_status !== "held") throw new AuctionError("You can accept the item once it has been delivered.");
  tx(db, () => {
    db.prepare(`UPDATE orders SET accepted_at = ?, delivery_review = CASE WHEN delivery_review = 'pending' THEN 'approved' ELSE delivery_review END WHERE id = ?`).run(now, o.id);
    release(db, o, now, "Winner confirmed the item is in good condition and as described.");
  });
}

export function canDispute(o: Order, now = Date.now()): boolean {
  if (o.status === "paid" || o.status === "shipped" || o.status === "returning") return true;
  // A signature delivery waiting for Bidwell's check has no release time yet: the winner can still report.
  return o.status === "delivered" && (o.release_at == null || now < o.release_at);
}

/** The buyer reports a problem. The money is frozen until an admin resolves it. */
export function openDispute(
  db: DatabaseSync,
  orderId: number,
  userId: number,
  reason: string,
  details: string,
  now = Date.now(),
  photos: string[] = []
): number {
  const o = requireOrder(db, orderId);
  if (o.buyer_id !== userId) throw new AuctionError("Only the winner can report a problem with this order.");
  if (o.status === "disputed") throw new AuctionError("There's already an open report for this order.");
  if (!canDispute(o, now)) {
    throw new AuctionError(
      o.status === "delivered" || o.status === "completed"
        ? "The time to report a problem has passed and the seller has been paid."
        : "You can report a problem once you've paid."
    );
  }
  if (!DISPUTE_REASONS.includes(reason)) throw new AuctionError("Choose what went wrong.");
  if (details.trim().length < 10) throw new AuctionError("Describe the problem in a sentence or two.");
  return tx(db, () => {
    const r = db
      .prepare(
        `INSERT INTO disputes (order_id, opened_by, reason, details, prev_status, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(o.id, userId, reason, details.trim().slice(0, 4000), o.status, now);
    const id = Number(r.lastInsertRowid);
    addDisputePhotos(db, id, userId, photos, now);
    db.prepare(`UPDATE orders SET escrow_status = 'frozen' WHERE id = ?`).run(o.id);
    setStatus(db, o.id, "disputed", `Winner reported a problem: ${reason}. Funds are frozen while Bidwell reviews it.`, now);
    cancelReleaseReminder(db, o, now);
    notify(db, o.seller_id, `Bidwell: the winner reported a problem with order #${o.id} (${reason}). Reply on the order page. Your payout waits for Bidwell's decision.`, now);
    return id;
  });
}

function addDisputePhotos(db: DatabaseSync, disputeId: number, userId: number, photos: string[], now: number) {
  for (const path of photos.slice(0, MAX_DISPUTE_PHOTOS)) {
    db.prepare(`INSERT INTO dispute_photos (dispute_id, user_id, path, created_at) VALUES (?, ?, ?, ?)`).run(disputeId, userId, path, now);
  }
}

/** Photos winners and sellers can attach to a reported problem. */
export const MAX_DISPUTE_PHOTOS = 3;

export function disputePhotos(db: DatabaseSync, disputeId: number) {
  return db.prepare(`SELECT * FROM dispute_photos WHERE dispute_id = ? ORDER BY id`).all(disputeId) as {
    id: number;
    dispute_id: number;
    user_id: number;
    path: string;
    created_at: number;
  }[];
}

export function respondToDispute(db: DatabaseSync, disputeId: number, userId: number, text: string, now = Date.now(), photos: string[] = []) {
  const d = getDispute(db, disputeId);
  if (!d) throw new AuctionError("Report not found.");
  const o = requireOrder(db, d.order_id);
  if (o.seller_id !== userId) throw new AuctionError("Only the seller can respond to this report.");
  if (d.status !== "open") throw new AuctionError("This report has already been resolved.");
  if (!text.trim()) throw new AuctionError("Write your response.");
  tx(db, () => {
    db.prepare(`UPDATE disputes SET seller_response = ? WHERE id = ?`).run(text.trim().slice(0, 4000), d.id);
    addDisputePhotos(db, d.id, userId, photos, now);
    event(db, o.id, "disputed", "Seller responded to the report.", now);
  });
}

export type Resolution = "refund" | "return" | "release" | "resume" | "transit_damage";

/** Who pays the trip back to the seller after an upheld report: whoever is at fault. */
export type ReturnPaidBy = "seller" | "buyer" | "split";
export const RETURN_PAYERS: { value: ReturnPaidBy; label: string }[] = [
  { value: "seller", label: "Seller (item not as described, faulty or wrong)" },
  { value: "buyer", label: "Winner" },
  { value: "split", label: "Split half and half (unclear)" },
];

/**
 * An admin settles a dispute:
 * - refund: the buyer gets their money back now (e.g. the item never arrived)
 * - return: a partner collects the item from the buyer and takes it to the seller; the buyer is
 *   refunded once the seller has it back. Whoever is at fault pays the return trip (returnPaidBy):
 *   the seller (who also gets a strike) when the item wasn't as described, the winner, or half each.
 * - transit_damage: the item was fine at pickup (photo) but damaged at handover. The winner is
 *   refunded in full, the seller is paid as normal, and the rider is charged the sale price.
 * - release: the seller is paid now
 * - resume: the order carries on from where it was (e.g. a late parcel that is still coming)
 * The caller must check the user is an admin.
 */
export function resolveDispute(
  db: DatabaseSync,
  disputeId: number,
  adminId: number,
  outcome: Resolution,
  note: string,
  now = Date.now(),
  courierId?: number,
  returnPaidBy: ReturnPaidBy = "seller"
) {
  const d = getDispute(db, disputeId);
  if (!d) throw new AuctionError("Report not found.");
  if (d.status !== "open") throw new AuctionError("This report has already been resolved.");
  if (!note.trim()) throw new AuctionError("Add a note explaining the decision. Both sides will see it.");
  const o = requireOrder(db, d.order_id);
  tx(db, () => {
    const status = outcome === "refund" || outcome === "return" || outcome === "transit_damage" ? "refunded" : outcome === "release" ? "released" : "resumed";
    db.prepare(`UPDATE disputes SET status = ?, admin_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`).run(
      status,
      note.trim(),
      adminId,
      now,
      d.id
    );
    if (outcome === "refund") {
      startRefund(db, o, now, `Bidwell resolved the report in the winner's favour: ${note.trim()}`);
    } else if (outcome === "return") {
      if (!o.delivered_at) throw new AuctionError("The item hasn't been delivered, so there's nothing to collect. Refund instead.");
      if (!RETURN_PAYERS.some((p) => p.value === returnPaidBy)) throw new AuctionError("Choose who pays for the return trip.");
      db.prepare(`UPDATE orders SET return_paid_by = ? WHERE id = ?`).run(returnPaidBy, o.id);
      const cost = o.return_fee_cents;
      const who =
        returnPaidBy === "seller"
          ? `The seller pays the ${formatMoney(cost)} return trip and the winner is refunded in full`
          : returnPaidBy === "buyer"
            ? `The winner pays the ${formatMoney(cost)} return trip, taken from their refund`
            : `The ${formatMoney(cost)} return trip is split between winner and seller`;
      startReturn(
        db,
        o,
        "dispute",
        now,
        `Bidwell resolved the report in the winner's favour: ${note.trim()} A delivery partner will collect the item from the winner and return it to the seller. ${who}, once the seller has it back.`,
        courierId
      );
      if (returnPaidBy === "seller") addStrike(db, o.seller_id, `Bidwell found that order #${o.id} wasn't as described.`, now);
      notify(db, o.buyer_id, `Bidwell: your report on order #${o.id} was upheld. A rider will collect the item. ${who}, once the seller has it back.`, now);
    } else if (outcome === "transit_damage") {
      if (!o.courier_id || !o.pickup_photo || !o.delivered_at)
        throw new AuctionError("Only for items the rider photographed at pickup and then delivered. Choose another decision.");
      startRefund(db, o, now, `Bidwell found the item was damaged on the way: ${note.trim()}`, o.total_cents);
      createSellerPayout(db, o, now);
      chargeDamage(db, o.courier_id, o.id, o.amount_cents, now);
      notify(db, o.seller_id, `Bidwell: order #${o.id} was damaged by the delivery partner. You're paid as normal.`, now);
    } else if (outcome === "release") {
      release(db, o, now, `Bidwell resolved the report in the seller's favour: ${note.trim()}`);
    } else {
      if (d.prev_status === "delivered") {
        // Give the buyer a fresh window, since their earlier one was interrupted.
        db.prepare(`UPDATE orders SET escrow_status = 'held', release_at = ? WHERE id = ?`).run(
          releaseTimeFor(now, o.auction_category),
          o.id
        );
      } else {
        db.prepare(`UPDATE orders SET escrow_status = 'held' WHERE id = ?`).run(o.id);
      }
      setStatus(db, o.id, d.prev_status, `Bidwell closed the report and the order continues: ${note.trim()}`, now);
    }
  });
}

export function getDispute(db: DatabaseSync, id: number): Dispute | undefined {
  return db.prepare(`SELECT * FROM disputes WHERE id = ?`).get(id) as Dispute | undefined;
}

export function disputesForOrder(db: DatabaseSync, orderId: number): Dispute[] {
  return db.prepare(`SELECT * FROM disputes WHERE order_id = ? ORDER BY id DESC`).all(orderId) as Dispute[];
}

/* --------------------------- Releasing and refunding --------------------------- */

type SplitInput = Pick<Order, "amount_cents" | "total_cents" | "delivery_fee_cents">;

/** Bidwell's fee on an order: a percent of the winning bid, or of the whole total if FEE_BASE=total. */
export function orderFee(o: SplitInput): number {
  return feeFor(feeBase() === "total" ? o.total_cents : o.amount_cents);
}

/** How the winner's payment splits when the sale completes. */
export function saleSplit(o: SplitInput) {
  const fee = orderFee(o);
  return { total: o.total_cents, fee, delivery: o.delivery_fee_cents, seller: o.total_cents - fee - o.delivery_fee_cents };
}

/** How much the winner gets back after a failed delivery: the total less the fee and delivery both ways. */
export function failedDeliverySplit(o: SplitInput & Pick<Order, "return_fee_cents">) {
  const fee = orderFee(o);
  const refund = Math.max(0, o.total_cents - fee - o.delivery_fee_cents - o.return_fee_cents);
  return { total: o.total_cents, fee, delivery: o.delivery_fee_cents, returnFee: o.return_fee_cents, refund };
}

/**
 * Takes what the member owes Bidwell (e.g. their share of a return trip) out of a payout, oldest
 * charge first. Returns the amount taken. Call inside a transaction.
 */
function takeCharges(db: DatabaseSync, userId: number, fromCents: number): number {
  const rows = db.prepare(`SELECT id, left_cents FROM member_charges WHERE user_id = ? AND left_cents > 0 ORDER BY id`).all(userId) as {
    id: number;
    left_cents: number;
  }[];
  let taken = 0;
  for (const r of rows) {
    const take = Math.min(r.left_cents, fromCents - taken);
    if (take <= 0) break;
    db.prepare(`UPDATE member_charges SET left_cents = left_cents - ? WHERE id = ?`).run(take, r.id);
    taken += take;
  }
  return taken;
}

/** What a member still owes Bidwell, taken from their next payouts. */
export function chargesOwed(db: DatabaseSync, userId: number): number {
  return (db.prepare(`SELECT COALESCE(SUM(left_cents), 0) AS n FROM member_charges WHERE user_id = ?`).get(userId) as { n: number }).n;
}

export function addCharge(db: DatabaseSync, userId: number, orderId: number, amountCents: number, reason: string, now: number) {
  if (amountCents <= 0) return;
  db.prepare(`INSERT INTO member_charges (user_id, order_id, amount_cents, left_cents, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
    userId,
    orderId,
    amountCents,
    amountCents,
    reason,
    now
  );
}

/** Queues the seller's payout for the order, less anything they owe. Returns [paid out, taken for charges]. */
function createSellerPayout(db: DatabaseSync, o: Order, now: number): [number, number] {
  const split = saleSplit(o);
  const owed = takeCharges(db, o.seller_id, split.seller);
  const net = split.seller - owed;
  const acct = getPayoutAccount(db, o.seller_id);
  db.prepare(
    `INSERT OR IGNORE INTO payouts (order_id, seller_id, gross_cents, fee_cents, delivery_fee_cents, amount_cents, currency, status, reference, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    o.id,
    o.seller_id,
    split.total,
    split.fee,
    split.delivery,
    net,
    currencyOf(db, o),
    acct ? "pending" : "waiting_details",
    `payout-ord${o.id}-${crypto.randomBytes(4).toString("hex")}`,
    now,
    now
  );
  notify(db, o.seller_id, `Bidwell: ${formatMoney(net)} for order #${o.id} is released to you${owed ? ` (${formatMoney(owed)} taken for what you owed Bidwell)` : ""}.`, now);
  return [net, owed];
}

function release(db: DatabaseSync, o: Order, now: number, why: string) {
  const split = saleSplit(o);
  db.prepare(`UPDATE orders SET escrow_status = 'released' WHERE id = ?`).run(o.id);
  cancelReleaseReminder(db, o, now);
  const [net, owed] = createSellerPayout(db, o, now);
  setStatus(
    db,
    o.id,
    "completed",
    `${why} ${formatMoney(net)} released to the seller (${formatMoney(split.total)} paid, less ${formatMoney(split.fee)} Bidwell fee and ${formatMoney(split.delivery)} delivery${owed ? `, and ${formatMoney(owed)} the seller owed Bidwell` : ""}).`,
    now
  );
}

function startRefund(db: DatabaseSync, o: Order, now: number, why: string, amountCents = o.total_cents) {
  const p = db
    .prepare(`SELECT reference, provider FROM payments WHERE order_id = ? AND status = 'success' ORDER BY id DESC LIMIT 1`)
    .get(o.id) as { reference: string; provider: string } | undefined;
  db.prepare(`UPDATE orders SET escrow_status = 'refunded' WHERE id = ?`).run(o.id);
  cancelReleaseReminder(db, o, now);
  notify(db, o.buyer_id, `Bidwell: ${formatMoney(amountCents)} is being refunded to you for order #${o.id}.`, now);
  db.prepare(
    `INSERT OR IGNORE INTO refunds (order_id, payment_reference, provider, amount_cents, currency, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(o.id, p?.reference ?? null, p?.provider ?? null, amountCents, currencyOf(db, o), p ? "pending" : "manual", now, now);
  setStatus(
    db,
    o.id,
    "refunded",
    `${why} ${formatMoney(amountCents)} is being refunded to the winner${p ? "" : " (paid offline, so Bidwell refunds it by hand)"}.`,
    now
  );
}

/**
 * The item is back with the seller. After a failed delivery the winner gets back what's left
 * after the fee and delivery both ways; after an upheld problem report they get everything back.
 */
export function settleReturnedOrder(db: DatabaseSync, orderId: number, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.status !== "returned" || !["held", "frozen"].includes(o.escrow_status)) return;
  if (o.return_kind === "dispute") {
    const r = disputeReturnSplit(o);
    tx(db, () => {
      if (r.sellerPays) addCharge(db, o.seller_id, o.id, r.sellerPays, `Return trip for order #${o.id}`, now);
      startRefund(
        db,
        o,
        now,
        r.buyerPays
          ? `The seller has the item back after the upheld report. ${formatMoney(r.buyerPays)} of the return trip comes out of the winner's refund.`
          : "The seller has the item back after the upheld report.",
        r.refund
      );
      if (r.sellerPays)
        notify(db, o.seller_id, `Bidwell: ${formatMoney(r.sellerPays)} for the return of order #${o.id} will be taken from your next payout.`, now);
    });
    return;
  }
  const s = failedDeliverySplit(o);
  tx(db, () =>
    startRefund(
      db,
      o,
      now,
      `Delivery failed ${MAX_DELIVERY_ATTEMPTS} times. From the ${formatMoney(s.total)} paid, Bidwell keeps the ${formatMoney(s.fee)} fee and ${formatMoney(s.delivery + s.returnFee)} for delivery and return.`,
      s.refund
    )
  );
}

/** Who pays what for the trip back after an upheld report, and what the winner gets back. */
export function disputeReturnSplit(o: Pick<Order, "total_cents" | "return_fee_cents" | "return_paid_by">) {
  const cost = o.return_fee_cents;
  const buyerPays = o.return_paid_by === "buyer" ? cost : o.return_paid_by === "split" ? Math.floor(cost / 2) : 0;
  const sellerPays = o.return_paid_by === "seller" ? cost : o.return_paid_by === "split" ? cost - buyerPays : 0;
  return { buyerPays, sellerPays, refund: Math.max(0, o.total_cents - buyerPays) };
}

function currencyOf(db: DatabaseSync, o: Order): string {
  const p = db.prepare(`SELECT currency FROM payments WHERE order_id = ? AND status = 'success' LIMIT 1`).get(o.id) as
    | { currency: string }
    | undefined;
  return p?.currency ?? process.env.NEXT_PUBLIC_CURRENCY ?? "USD";
}

/**
 * Releases delivered orders whose problem-reporting window passed with no acceptance and no report.
 * Safe to run as often as you like (it runs on page loads and from the cron endpoint).
 */
export function runEscrowTimers(db: DatabaseSync, now = Date.now()): { released: number } {
  const due = db
    .prepare(`SELECT id FROM orders WHERE status = 'delivered' AND escrow_status = 'held' AND release_at <= ?`)
    .all(now) as { id: number }[];
  for (const { id } of due) {
    tx(db, () => {
      const o = getOrder(db, id);
      if (o?.status === "delivered" && o.escrow_status === "held")
        release(db, o, now, "No problem was reported in the check period after delivery.");
    });
  }
  // Items handed back to the seller after failed deliveries: refund the winner what's left.
  const returned = db.prepare(`SELECT id FROM orders WHERE status = 'returned' AND escrow_status IN ('held','frozen')`).all() as { id: number }[];
  for (const { id } of returned) settleReturnedOrder(db, id, now);
  const deadlines = runOrderDeadlines(db, now);
  return { released: due.length, ...deadlines };
}

/* -------------------------------- Deadlines -------------------------------- */

/** Adds a strike. At MAX_STRIKES the member can no longer bid or sell. */
export function addStrike(db: DatabaseSync, userId: number, why: string, now = Date.now()) {
  db.prepare(`UPDATE users SET strikes = strikes + 1 WHERE id = ?`).run(userId);
  const { strikes } = db.prepare(`SELECT strikes FROM users WHERE id = ?`).get(userId) as { strikes: number };
  notify(
    db,
    userId,
    strikes >= MAX_STRIKES
      ? `Bidwell: ${why} You now have ${strikes} strikes, so your account can't bid or sell. Contact Bidwell.`
      : `Bidwell: ${why} That's a strike (${strikes} of ${MAX_STRIKES}). At ${MAX_STRIKES} your account can't bid or sell.`,
    now
  );
}

export function clearStrikes(db: DatabaseSync, userId: number) {
  db.prepare(`UPDATE users SET strikes = 0 WHERE id = ?`).run(userId);
}

/** The next-highest bidder who isn't the current winner, at their own highest bid. */
function runnerUp(db: DatabaseSync, auctionId: number, excludeUserId: number) {
  return db
    .prepare(
      `SELECT b.user_id, MAX(b.amount_cents) AS amount_cents FROM bids b JOIN users u ON u.id = b.user_id
       WHERE b.auction_id = ? AND b.user_id <> ? AND u.strikes < ? GROUP BY b.user_id ORDER BY amount_cents DESC, MIN(b.id) ASC LIMIT 1`
    )
    .get(auctionId, excludeUserId, MAX_STRIKES) as { user_id: number; amount_cents: number } | undefined;
}

/**
 * Deadlines that keep orders moving:
 * - A winner who hasn't paid by the deadline gets a strike, and the item is offered once to the
 *   next-highest bidder at their own bid. If there's nobody, or they don't pay either, the order
 *   is cancelled.
 * - A seller who hasn't had the item ready for collection by the deadline gets a strike and the
 *   winner is refunded in full.
 */
export function runOrderDeadlines(db: DatabaseSync, now = Date.now()) {
  const pay = db.prepare(`SELECT id FROM orders WHERE status IN ('awaiting_address','awaiting_payment') AND COALESCE(pay_by, created_at + ?) <= ?`).all(
    payByFrom(0),
    now
  ) as { id: number }[];
  let lapsed = 0;
  for (const { id } of pay) {
    tx(db, () => {
      const o = getOrder(db, id);
      if (!o || !["awaiting_address", "awaiting_payment"].includes(o.status)) return;
      lapsed++;
      db.prepare(`UPDATE payments SET status = 'failed', updated_at = ? WHERE order_id = ? AND status = 'pending'`).run(now, o.id);
      if (o.offer_round === 0) addStrike(db, o.buyer_id, `you didn't pay for "${o.auction_title}" in time.`, now);
      const next = o.offer_round === 0 ? runnerUp(db, o.auction_id, o.buyer_id) : undefined;
      if (next) {
        db.prepare(
          `UPDATE orders SET buyer_id = ?, amount_cents = ?, total_cents = ?, delivery_fee_cents = 0, return_fee_cents = 0, offer_round = 1, pay_by = ?,
             ship_name = NULL, ship_phone = NULL, ship_line1 = NULL, ship_line2 = NULL, ship_city = NULL, ship_region = NULL, ship_postal = NULL,
             ship_country = NULL, ship_lat = NULL, ship_lng = NULL WHERE id = ?`
        ).run(next.user_id, next.amount_cents, next.amount_cents, payByFrom(now), o.id);
        db.prepare(`UPDATE auctions SET winner_id = ? WHERE id = ?`).run(next.user_id, o.auction_id);
        setStatus(
          db,
          o.id,
          "awaiting_address",
          `The winner didn't pay in time. Offered to the next-highest bidder at their bid of ${formatMoney(next.amount_cents)}.`,
          now
        );
        notify(
          db,
          next.user_id,
          `Bidwell: the winner of "${o.auction_title}" didn't pay. It's yours for your bid of ${formatMoney(next.amount_cents)} if you pay within ${hoursText(paymentDeadlineHours())} (order #${o.id}). You can decline with no penalty.`,
          now
        );
      } else {
        setStatus(db, o.id, "cancelled", o.offer_round === 0 ? "The winner didn't pay in time and there was no other bidder." : "The second-chance offer wasn't taken up in time.", now);
        notify(db, o.seller_id, `Bidwell: order #${o.id} ("${o.auction_title}") was cancelled because it wasn't paid. You can list it again.`, now);
      }
    });
  }
  const ship = db.prepare(`SELECT id FROM orders WHERE status = 'paid' AND ready_at IS NULL AND ship_by IS NOT NULL AND ship_by <= ?`).all(now) as {
    id: number;
  }[];
  for (const { id } of ship) {
    tx(db, () => {
      const o = getOrder(db, id);
      if (!o || o.status !== "paid" || o.ready_at) return;
      addStrike(db, o.seller_id, `order #${o.id} wasn't ready for collection in time, so the winner is being refunded.`, now);
      startRefund(db, o, now, "The seller didn't have the item ready for collection in time.");
    });
  }
  return { lapsed, notShipped: ship.length };
}

/** A runner-up who was offered the item turns it down. No strike. */
export function declineSecondChance(db: DatabaseSync, orderId: number, userId: number, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.buyer_id !== userId || o.offer_round !== 1 || !["awaiting_address", "awaiting_payment"].includes(o.status))
    throw new AuctionError("There's no offer to decline on this order.");
  tx(db, () => {
    db.prepare(`UPDATE payments SET status = 'failed', updated_at = ? WHERE order_id = ? AND status = 'pending'`).run(now, o.id);
    setStatus(db, o.id, "cancelled", "The next-highest bidder declined the offer.", now);
    notify(db, o.seller_id, `Bidwell: order #${o.id} ("${o.auction_title}") was cancelled. The runner-up declined. You can list it again.`, now);
  });
}

/* ---------------------------------- Payouts --------------------------------- */

export function getPayoutAccount(db: DatabaseSync, userId: number): PayoutAccount | undefined {
  return db.prepare(`SELECT * FROM payout_accounts WHERE user_id = ?`).get(userId) as PayoutAccount | undefined;
}

/** Saves where a seller wants to be paid, and queues any payouts that were waiting on it. */
export function savePayoutAccount(
  db: DatabaseSync,
  userId: number,
  input: { method: "bank" | "mobile_money"; bankCode: string; bankName: string; accountNumber: string; accountName: string },
  now = Date.now()
) {
  const num = input.accountNumber.replace(/[\s-]/g, "");
  if (!["bank", "mobile_money"].includes(input.method)) throw new AuctionError("Choose bank account or mobile money.");
  if (!input.bankCode) throw new AuctionError(input.method === "bank" ? "Choose your bank." : "Choose your mobile money network.");
  if (!/^\d{6,20}$/.test(num)) throw new AuctionError("Enter a valid account or phone number (digits only).");
  if (!input.accountName.trim()) throw new AuctionError("Enter the name on the account.");
  const before = getPayoutAccount(db, userId);
  const changed = before && (before.account_number !== num || before.bank_code !== input.bankCode);
  tx(db, () => {
    db.prepare(
      `INSERT INTO payout_accounts (user_id, method, bank_code, bank_name, account_number, account_name, recipient_code, updated_at, hold_until)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL)
       ON CONFLICT(user_id) DO UPDATE SET method = excluded.method, bank_code = excluded.bank_code,
         bank_name = excluded.bank_name, account_number = excluded.account_number,
         account_name = excluded.account_name, recipient_code = NULL, updated_at = excluded.updated_at, hold_until = excluded.hold_until`
    ).run(userId, input.method, input.bankCode, input.bankName, num, input.accountName.trim(), now);
    if (changed) {
      // Changing where money goes is what someone who broke into the account would do: wait, and tell the owner.
      db.prepare(`UPDATE payout_accounts SET hold_until = ? WHERE user_id = ?`).run(now + PAYOUT_HOLD_HOURS * 3_600_000, userId);
      const msg = `Bidwell: payouts for this account now go to ${input.bankName} ending ${num.slice(-4)}. They wait ${hoursText(PAYOUT_HOLD_HOURS)} first. If this wasn't you, contact Bidwell now.`;
      notify(db, userId, msg, now);
      if (before.method === "mobile_money") notifyPhone(db, before.account_number, msg, now);
    }
    db.prepare(
      `UPDATE payouts SET status = 'pending', failure_reason = NULL, updated_at = ? WHERE seller_id = ? AND status IN ('waiting_details', 'failed')`
    ).run(now, userId);
  });
}

export function payoutsForSeller(db: DatabaseSync, userId: number) {
  return db
    .prepare(
      `SELECT p.*, a.title AS auction_title FROM payouts p JOIN orders o ON o.id = p.order_id JOIN auctions a ON a.id = o.auction_id
       WHERE p.seller_id = ? ORDER BY p.id DESC`
    )
    .all(userId) as (Payout & { auction_title: string })[];
}

/** Money the seller has sold for that is still held, keyed by order. */
export function heldForSeller(db: DatabaseSync, userId: number) {
  return db
    .prepare(
      `SELECT o.id, (o.total_cents - o.delivery_fee_cents) AS amount_cents, o.status, o.release_at, a.title AS auction_title FROM orders o JOIN auctions a ON a.id = o.auction_id
       WHERE o.seller_id = ? AND o.escrow_status IN ('held', 'frozen') ORDER BY o.id DESC`
    )
    .all(userId) as { id: number; amount_cents: number; status: OrderStatus; release_at: number | null; auction_title: string }[];
}

export function getPayoutForOrder(db: DatabaseSync, orderId: number): Payout | undefined {
  return db.prepare(`SELECT * FROM payouts WHERE order_id = ?`).get(orderId) as Payout | undefined;
}

export function getRefundForOrder(db: DatabaseSync, orderId: number): Refund | undefined {
  return db.prepare(`SELECT * FROM refunds WHERE order_id = ?`).get(orderId) as Refund | undefined;
}

/**
 * Sends every queued payout through the payout provider. Each payout is claimed (moved to
 * "processing") before the network call, so two runs at once can't pay the same order twice.
 */
export async function processPayouts(db: DatabaseSync, provider: PaymentProvider | undefined, now = Date.now()) {
  if (!provider?.payouts) return { sent: 0, failed: 0 };
  const queued = db
    .prepare(
      `SELECT p.id FROM payouts p LEFT JOIN payout_accounts a ON a.user_id = p.seller_id
       WHERE p.status = 'pending' AND COALESCE(a.hold_until, 0) <= ? ORDER BY p.id`
    )
    .all(now) as { id: number }[];
  let sent = 0;
  let failed = 0;
  for (const { id } of queued) {
    const claimed = db
      .prepare(`UPDATE payouts SET status = 'processing', provider = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'`)
      .run(provider.id, now, id);
    if (!claimed.changes) continue;
    const p = db.prepare(`SELECT * FROM payouts WHERE id = ?`).get(id) as Payout;
    const fail = (why: string) => {
      db.prepare(`UPDATE payouts SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?`).run(why, Date.now(), id);
      failed++;
    };
    try {
      const acct = getPayoutAccount(db, p.seller_id);
      if (!acct) {
        db.prepare(`UPDATE payouts SET status = 'waiting_details', updated_at = ? WHERE id = ?`).run(Date.now(), id);
        continue;
      }
      let recipient = acct.recipient_code;
      if (!recipient) {
        recipient = await provider.payouts.createRecipient({
          method: acct.method,
          name: acct.account_name,
          accountNumber: acct.account_number,
          bankCode: acct.bank_code,
          currency: p.currency,
        });
        db.prepare(`UPDATE payout_accounts SET recipient_code = ? WHERE user_id = ?`).run(recipient, acct.user_id);
      }
      const r = await provider.payouts.transfer({
        amountCents: p.amount_cents,
        currency: p.currency,
        recipient,
        reference: p.reference,
        reason: `Bidwell sale, order #${p.order_id}`,
      });
      if (r.status === "failed") fail(r.message ?? "The transfer was declined.");
      else {
        applyTransferResult(db, p.reference, r.status, r.providerRef);
        sent++;
      }
    } catch (e) {
      fail((e as Error).message);
    }
  }
  return { sent, failed };
}

/** Records a transfer outcome, from processPayouts or from the provider's webhook. */
export function applyTransferResult(
  db: DatabaseSync,
  reference: string,
  status: "paid" | "processing" | "failed",
  providerRef?: string,
  message?: string,
  now = Date.now()
) {
  const p = db.prepare(`SELECT * FROM payouts WHERE reference = ?`).get(reference) as Payout | undefined;
  if (!p || p.status === "paid") return;
  tx(db, () => {
    db.prepare(
      `UPDATE payouts SET status = ?, provider_ref = COALESCE(?, provider_ref), failure_reason = ?, updated_at = ? WHERE id = ?`
    ).run(status, providerRef ?? null, status === "failed" ? message ?? "Transfer failed" : null, now, p.id);
    if (status === "paid") event(db, p.order_id, "completed", `${formatMoney(p.amount_cents)} paid out to the seller.`, now);
  });
}

/** An admin puts a failed payout back in the queue. */
export function retryPayout(db: DatabaseSync, payoutId: number, now = Date.now()) {
  const r = db
    .prepare(`UPDATE payouts SET status = 'pending', failure_reason = NULL, updated_at = ? WHERE id = ? AND status = 'failed'`)
    .run(now, payoutId);
  if (!r.changes) throw new AuctionError("Only failed payouts can be retried.");
}

/** Sends queued refunds back through the provider that took the payment. */
export async function processRefunds(db: DatabaseSync, providerFor: (id: string) => PaymentProvider | undefined, now = Date.now()) {
  const queued = db.prepare(`SELECT * FROM refunds WHERE status = 'pending' ORDER BY id`).all() as Refund[];
  for (const r of queued) {
    const provider = r.provider ? providerFor(r.provider) : undefined;
    if (!provider || !r.payment_reference) continue;
    const claimed = db.prepare(`UPDATE refunds SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending'`).run(now, r.id);
    if (!claimed.changes) continue;
    const res = await provider.refund(r.payment_reference, r.amount_cents);
    applyRefundResult(db, r.payment_reference, res.status, res.providerRef, res.message);
  }
}

export function applyRefundResult(
  db: DatabaseSync,
  paymentReference: string,
  status: "processed" | "processing" | "failed",
  providerRef?: string,
  message?: string,
  now = Date.now()
) {
  const r = db.prepare(`SELECT * FROM refunds WHERE payment_reference = ?`).get(paymentReference) as Refund | undefined;
  if (!r || r.status === "processed") return;
  tx(db, () => {
    db.prepare(
      `UPDATE refunds SET status = ?, provider_ref = COALESCE(?, provider_ref), failure_reason = ?, updated_at = ? WHERE id = ?`
    ).run(status, providerRef ?? null, status === "failed" ? message ?? "Refund failed" : null, now, r.id);
    if (status === "processed") event(db, r.order_id, "refunded", `${formatMoney(r.amount_cents)} refunded to the winner.`, now);
  });
}

export function retryRefund(db: DatabaseSync, refundId: number, now = Date.now()) {
  const r = db.prepare(`UPDATE refunds SET status = 'pending', failure_reason = NULL, updated_at = ? WHERE id = ? AND status = 'failed'`).run(now, refundId);
  if (!r.changes) throw new AuctionError("Only failed refunds can be retried.");
}

export function markRefundDoneManually(db: DatabaseSync, refundId: number, now = Date.now()) {
  const r = db.prepare(`SELECT * FROM refunds WHERE id = ?`).get(refundId) as Refund | undefined;
  if (!r || !["manual", "failed"].includes(r.status)) throw new AuctionError("Only offline or failed refunds can be marked as done by hand.");
  tx(db, () => {
    db.prepare(`UPDATE refunds SET status = 'processed', failure_reason = NULL, updated_at = ? WHERE id = ?`).run(now, r.id);
    event(db, r.order_id, "refunded", `Bidwell refunded ${formatMoney(r.amount_cents)} to the winner by hand.`, now);
  });
}

/* ----------------------------------- Admin ---------------------------------- */

const envList = (name: string) =>
  (process.env[name] ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export function isAdminEmail(email: string): boolean {
  return envList("ADMIN_EMAILS").includes(email.toLowerCase());
}

/**
 * An admin's email must be in ADMIN_EMAILS and, when ADMIN_PHONES is set, their verified phone
 * must be in it too. Bidwell doesn't confirm email addresses, so a phone proven by text message
 * is what stops someone signing up with an admin's email before they do.
 */
/** Admins must have confirmed their email address and (once ADMIN_PHONES is set) their phone. */
export function isAdminUser(u: { email: string; email_verified_at?: number | null; phone?: string | null; phone_verified_at?: number | null }): boolean {
  if (!isAdminEmail(u.email) || !u.email_verified_at) return false;
  const phones = envList("ADMIN_PHONES").map((p) => p.replace(/[^\d+]/g, "").replace(/^0/, "+233"));
  if (phones.length === 0) return process.env.LIVE_MODE !== "1" && !!u.phone_verified_at;
  return !!u.phone && !!u.phone_verified_at && phones.includes(u.phone);
}

/** Admin is set up the weak way (email only), so the admin page shows a warning. */
export function adminPhonesMissing(): boolean {
  return envList("ADMIN_PHONES").length === 0;
}

function returnedFees(db: DatabaseSync): number {
  const rows = db
    .prepare(`SELECT amount_cents, total_cents, delivery_fee_cents FROM orders WHERE returned_at IS NOT NULL AND status = 'refunded' AND COALESCE(return_kind, 'failed_delivery') = 'failed_delivery'`)
    .all() as { amount_cents: number; total_cents: number; delivery_fee_cents: number }[];
  return rows.reduce((s, r) => s + orderFee(r), 0);
}

/** Paystack's charge, in percent, used to estimate what payments cost Bidwell. Paystack keeps it even on refunds. */
export function processingPercent(): number {
  const n = Number(process.env.PROCESSING_FEE_PERCENT ?? 1.95);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function adminOverview(db: DatabaseSync) {
  const sum = (sql: string) => (db.prepare(sql).get() as { n: number | null }).n ?? 0;
  return {
    heldCents: sum(`SELECT SUM(total_cents) AS n FROM orders WHERE escrow_status = 'held'`),
    frozenCents: sum(`SELECT SUM(total_cents) AS n FROM orders WHERE escrow_status = 'frozen'`),
    deliveryCents: sum(`SELECT SUM(delivery_fee_cents + CASE WHEN returned_at IS NOT NULL THEN return_fee_cents ELSE 0 END) AS n FROM orders WHERE status IN ('completed','refunded') AND (escrow_status = 'released' OR returned_at IS NOT NULL)`),
    owedCents: sum(`SELECT SUM(amount_cents) AS n FROM payouts WHERE status IN ('waiting_details','pending','processing','failed')`),
    feesCents: sum(`SELECT SUM(fee_cents) AS n FROM payouts`) + returnedFees(db),
    openDisputes: sum(`SELECT COUNT(*) AS n FROM disputes WHERE status = 'open'`),
    processingCents: Math.round((sum(`SELECT SUM(amount_cents) AS n FROM payments WHERE status = 'success'`) * processingPercent()) / 100),
    toGiveBackCents: sum(`SELECT SUM(amount_cents) AS n FROM payments WHERE mismatch = 1`),
  };
}

const ORDER_COLS = `o.id, o.total_cents AS amount_cents, o.status, o.escrow_status, o.release_at, a.title AS auction_title,
  bu.name AS buyer_name, se.name AS seller_name`;
const ORDER_JOIN = `JOIN orders o ON o.id = x.order_id JOIN auctions a ON a.id = o.auction_id
  JOIN users bu ON bu.id = o.buyer_id JOIN users se ON se.id = o.seller_id`;

export function adminDisputes(db: DatabaseSync, which: "open" | "closed") {
  return db
    .prepare(
      `SELECT x.*, ${ORDER_COLS}, (SELECT COUNT(*) FROM disputes y WHERE y.opened_by = x.opened_by) AS buyer_reports FROM disputes x ${ORDER_JOIN}
       WHERE x.status ${which === "open" ? "= 'open'" : "<> 'open'"} ORDER BY x.id ${which === "open" ? "ASC" : "DESC"} LIMIT 100`
    )
    .all() as (Dispute & { amount_cents: number; auction_title: string; buyer_name: string; seller_name: string; buyer_reports: number })[];
}

export function adminHeldOrders(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT o.id, o.total_cents AS amount_cents, o.status, o.escrow_status, o.release_at, a.title AS auction_title, bu.name AS buyer_name, se.name AS seller_name
       FROM orders o JOIN auctions a ON a.id = o.auction_id JOIN users bu ON bu.id = o.buyer_id JOIN users se ON se.id = o.seller_id
       WHERE o.escrow_status IN ('held','frozen') ORDER BY COALESCE(o.release_at, 9e15) ASC`
    )
    .all() as { id: number; amount_cents: number; status: OrderStatus; escrow_status: string; release_at: number | null; auction_title: string; buyer_name: string; seller_name: string }[];
}

export function adminAwaitingPayment(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT o.id, o.total_cents AS amount_cents, a.title AS auction_title, bu.name AS buyer_name, bu.email AS buyer_email
       FROM orders o JOIN auctions a ON a.id = o.auction_id JOIN users bu ON bu.id = o.buyer_id
       WHERE o.status = 'awaiting_payment' ORDER BY o.id`
    )
    .all() as { id: number; amount_cents: number; auction_title: string; buyer_name: string; buyer_email: string }[];
}

export function adminPayouts(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT x.*, a.title AS auction_title, u.name AS seller_name FROM payouts x
       JOIN orders o ON o.id = x.order_id JOIN auctions a ON a.id = o.auction_id JOIN users u ON u.id = x.seller_id
       ORDER BY CASE x.status WHEN 'failed' THEN 0 WHEN 'waiting_details' THEN 1 WHEN 'pending' THEN 2 WHEN 'processing' THEN 3 ELSE 4 END, x.id DESC
       LIMIT 200`
    )
    .all() as (Payout & { auction_title: string; seller_name: string })[];
}

export function adminRefunds(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT x.*, a.title AS auction_title, u.name AS buyer_name FROM refunds x
       JOIN orders o ON o.id = x.order_id JOIN auctions a ON a.id = o.auction_id JOIN users u ON u.id = o.buyer_id
       ORDER BY CASE x.status WHEN 'failed' THEN 0 WHEN 'manual' THEN 1 ELSE 2 END, x.id DESC LIMIT 200`
    )
    .all() as (Refund & { auction_title: string; buyer_name: string })[];
}

/* ------------------------------ Admin work queues ------------------------------ */

/** Paid orders whose seller has the item ready (or not yet), waiting for Bidwell to assign a partner. */
export function adminToAssign(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT o.id, o.amount_cents, o.ready_at, o.ship_by, a.title AS auction_title, a.pickup_city, a.pickup_region, o.ship_city, o.ship_region, se.name AS seller_name
       FROM orders o JOIN auctions a ON a.id = o.auction_id JOIN users se ON se.id = o.seller_id
       WHERE o.status = 'paid' ORDER BY o.ready_at IS NULL, o.ready_at, o.id`
    )
    .all() as { id: number; amount_cents: number; ready_at: number | null; ship_by: number | null; auction_title: string; pickup_city: string | null; pickup_region: string | null; ship_city: string | null; ship_region: string | null; seller_name: string }[];
}

/** Signature deliveries waiting for a check, and orders with every failed attempt recorded. */
export function adminDeliveryChecks(db: DatabaseSync) {
  const signatures = db
    .prepare(
      `SELECT o.id, a.title AS auction_title, o.carrier, o.delivered_at FROM orders o JOIN auctions a ON a.id = o.auction_id
       WHERE o.status = 'delivered' AND o.delivery_review = 'pending' ORDER BY o.delivered_at`
    )
    .all() as { id: number; auction_title: string; carrier: string; delivered_at: number }[];
  const failed = db
    .prepare(
      `SELECT o.id, a.title AS auction_title, o.carrier FROM orders o JOIN auctions a ON a.id = o.auction_id
       WHERE o.status = 'shipped' AND (SELECT COUNT(*) FROM delivery_attempts d WHERE d.order_id = o.id AND d.voided = 0) >= ?`
    )
    .all(MAX_DELIVERY_ATTEMPTS) as { id: number; auction_title: string; carrier: string }[];
  return { signatures, failed };
}

/** Payments that arrived but didn't count (cancelled checkout or wrong amount). Bidwell refunds them in Paystack. */
export function adminMismatchedPayments(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT p.*, a.title AS auction_title, u.name AS buyer_name FROM payments p JOIN orders o ON o.id = p.order_id
       JOIN auctions a ON a.id = o.auction_id JOIN users u ON u.id = o.buyer_id WHERE p.mismatch = 1 ORDER BY p.id DESC LIMIT 100`
    )
    .all() as { id: number; order_id: number; reference: string; amount_cents: number; provider: string; auction_title: string; buyer_name: string; updated_at: number }[];
}

/** Members with strikes. */
export function adminStruck(db: DatabaseSync) {
  return db.prepare(`SELECT id, name, email, strikes FROM users WHERE strikes > 0 ORDER BY strikes DESC, id`).all() as {
    id: number;
    name: string;
    email: string;
    strikes: number;
  }[];
}
