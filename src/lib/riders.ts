/**
 * Pay for delivery partners (James, 2026-12-14):
 * - a share of the delivery fee (RIDER_SHARE_PERCENT) for each delivery confirmed by the winner's
 *   code (or by a signature and photo that Bidwell has checked), and the same share of the return
 *   fee for a return trip;
 * - a fixed amount (FAILED_ATTEMPT_PAY) for each failed attempt Bidwell accepts;
 * - minus the item's sale price if it was damaged between the pickup photo and the handover.
 * Bidwell pays riders what they're owed and marks it paid on the admin page.
 */
import type { DatabaseSync } from "./db.ts";
import { failedAttemptPay, riderSharePercent } from "./rules.ts";
import { notify } from "./notify.ts";
import { formatMoney } from "./money.ts";

export type RiderEarning = {
  id: number;
  courier_id: number;
  order_id: number;
  kind: "delivery" | "attempt" | "return" | "damage";
  attempt_id: number;
  amount_cents: number;
  status: "owed" | "paid";
  note: string | null;
  created_at: number;
  paid_at: number | null;
};

/** The rider's share of a delivery or return fee. */
export function riderShare(feeCents: number): number {
  return Math.round((feeCents * riderSharePercent()) / 100);
}

export function attemptPayCents(): number {
  return Math.round(failedAttemptPay() * 100);
}

function add(db: DatabaseSync, courierId: number, orderId: number, kind: RiderEarning["kind"], amount: number, note: string, now: number, attemptId = 0) {
  if (!courierId || amount === 0) return;
  db.prepare(
    `INSERT OR IGNORE INTO rider_earnings (courier_id, order_id, kind, attempt_id, amount_cents, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(courierId, orderId, kind, attemptId, amount, note, now);
}

/** Pay for a confirmed delivery, plus any accepted failed attempts before it. Call inside a transaction. */
export function earnDelivery(db: DatabaseSync, o: { id: number; courier_id: number | null; delivery_fee_cents: number }, now: number) {
  if (!o.courier_id) return;
  add(db, o.courier_id, o.id, "delivery", riderShare(o.delivery_fee_cents), `Delivered order #${o.id}`, now);
  earnAttempts(db, o.id, now);
}

/** Pay for each failed attempt on the order that Bidwell hasn't thrown out. Call inside a transaction. */
export function earnAttempts(db: DatabaseSync, orderId: number, now: number) {
  const rows = db.prepare(`SELECT id, courier_id, attempt_no FROM delivery_attempts WHERE order_id = ? AND voided = 0`).all(orderId) as {
    id: number;
    courier_id: number;
    attempt_no: number;
  }[];
  for (const a of rows) add(db, a.courier_id, orderId, "attempt", attemptPayCents(), `Failed attempt ${a.attempt_no} on order #${orderId}`, now, a.id);
}

/** Pay for taking an item back to the seller. Call inside a transaction. */
export function earnReturn(db: DatabaseSync, o: { id: number; courier_id: number | null; return_fee_cents: number }, now: number) {
  if (!o.courier_id) return;
  add(db, o.courier_id, o.id, "return", riderShare(o.return_fee_cents), `Returned order #${o.id} to the seller`, now);
}

/** Charges the rider for an item damaged in their care, up to its sale price. Call inside a transaction. */
export function chargeDamage(db: DatabaseSync, courierId: number, orderId: number, amountCents: number, now: number) {
  add(db, courierId, orderId, "damage", -Math.abs(amountCents), `Item damaged on the way, order #${orderId}`, now);
  notify(db, courierId, `Bidwell: order #${orderId} was damaged on the way. ${formatMoney(amountCents)} is taken from your delivery pay.`, now);
}

export function earningsFor(db: DatabaseSync, courierId: number, limit = 100): RiderEarning[] {
  return db.prepare(`SELECT * FROM rider_earnings WHERE courier_id = ? ORDER BY id DESC LIMIT ?`).all(courierId, limit) as RiderEarning[];
}

/** What Bidwell owes the rider now (negative if they owe Bidwell for damage). */
export function owedTo(db: DatabaseSync, courierId: number): number {
  const r = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS n FROM rider_earnings WHERE courier_id = ? AND status = 'owed'`).get(courierId) as { n: number };
  return r.n;
}

/** Riders with unpaid earnings, for the admin page. */
export function ridersOwed(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT u.id, u.name, u.company, u.phone, SUM(e.amount_cents) AS owed_cents, COUNT(*) AS items
       FROM rider_earnings e JOIN users u ON u.id = e.courier_id WHERE e.status = 'owed' GROUP BY u.id ORDER BY owed_cents DESC`
    )
    .all() as { id: number; name: string; company: string | null; phone: string | null; owed_cents: number; items: number }[];
}

/** Bidwell has paid the rider everything owed. Only when the balance is positive. Returns the amount. */
export function markRiderPaid(db: DatabaseSync, courierId: number, now = Date.now()): number {
  const owed = owedTo(db, courierId);
  if (owed <= 0) return 0;
  db.prepare(`UPDATE rider_earnings SET status = 'paid', paid_at = ? WHERE courier_id = ? AND status = 'owed'`).run(now, courierId);
  notify(db, courierId, `Bidwell: ${formatMoney(owed)} delivery pay has been sent to you.`, now);
  return owed;
}
