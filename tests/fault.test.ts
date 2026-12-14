/** Who pays when things go wrong: returns after a report, rider pay and damage, insured couriers. */
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { getDb, type DatabaseSync } from "../src/lib/db.ts";
import { registerUser } from "../src/lib/users.ts";
import {
  addDeliveryPartner,
  applyPaymentResult,
  assignCourier,
  closeDueAuctions,
  confirmDeliveryByPartner,
  confirmPickup,
  confirmReturnToSeller,
  createAuction,
  createPayment,
  getOrder,
  getOrderForAuction,
  placeBid,
  recordFailedAttempt,
  reviewFailedAttempts,
  setShippingAddress,
} from "../src/lib/auctions.ts";
import {
  acceptItem,
  chargesOwed,
  getPayoutForOrder,
  getRefundForOrder,
  openDispute,
  resolveDispute,
  runEscrowTimers,
  saleSplit,
  type ReturnPaidBy,
} from "../src/lib/escrow.ts";
import { earningsFor, markRiderPaid, owedTo } from "../src/lib/riders.ts";
import { markVerifiedForTesting } from "../src/lib/verify.ts";
import { setDeliveryRate } from "../src/lib/delivery.ts";
import { BANDS, SIZES } from "../src/lib/places.ts";

const HOUR = 3_600_000;
process.env.PLATFORM_FEE_PERCENT = "10";
delete process.env.RIDER_SHARE_PERCENT;
delete process.env.FAILED_ATTEMPT_PAY;
delete process.env.INSURED_COURIER_ABOVE;

let n = 0;
function member(db: DatabaseSync, name: string) {
  n++;
  const u = registerUser(db, `${name.toLowerCase()}${n}@example.com`, name, "password123");
  markVerifiedForTesting(db, u.id, `+23320${String(1_000_000 + n).slice(-7)}`);
  return u;
}

function setup() {
  const db = getDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "auction-fault-")), "t.db"));
  for (const s of SIZES) for (const b of BANDS) setDeliveryRate(db, s.value, b.value, 3_000); // GHS 30 delivery
  const seller = member(db, "Seller");
  const buyer = member(db, "Buyer");
  const rider = member(db, "Rider");
  const admin = member(db, "Admin");
  addDeliveryPartner(db, rider.email, "Speedaf");
  return { db, seller, buyer, rider, admin };
}

/** A won and paid order for `bidCents`. */
function paidOrder(db: DatabaseSync, sellerId: number, buyerId: number, bidCents = 10_000) {
  const t0 = Date.now() - 2 * HOUR;
  const id = createAuction(
    db,
    { sellerId, title: "Lamp", description: "Works", category: "Other", condition: "Used - Good", imagePath: null,
      startingBidCents: bidCents, minIncrementCents: 500, endsAt: t0 + HOUR, pickupCity: "Accra", pickupRegion: "Greater Accra" },
    t0
  );
  placeBid(db, id, buyerId, bidCents, t0 + 1);
  closeDueAuctions(db, t0 + HOUR);
  const o = getOrderForAuction(db, id)!;
  setShippingAddress(db, o.id, buyerId, { name: "Kofi", phone: "0241234567", line1: "1 Ring Rd", city: "Accra", region: "Greater Accra", country: "Ghana" });
  const p = createPayment(db, o.id, buyerId, "demo", "GHS");
  applyPaymentResult(db, p.reference, { status: "success", amountCents: p.amount_cents, currency: "GHS" }, "demo");
  return o.id;
}

function deliver(db: DatabaseSync, orderId: number, riderId: number) {
  assignCourier(db, orderId, riderId, "");
  confirmPickup(db, orderId, riderId, "pickup.jpg");
  confirmDeliveryByPartner(db, orderId, riderId, { method: "code", code: getOrder(db, orderId)!.delivery_code!, recipientName: "Kofi", photoPath: "hand.jpg" });
}

function upheldReturn(payer: ReturnPaidBy) {
  const s = setup();
  const orderId = paidOrder(s.db, s.seller.id, s.buyer.id);
  deliver(s.db, orderId, s.rider.id);
  const d = openDispute(s.db, orderId, s.buyer.id, "Item not as described", "Different model from the photos.");
  resolveDispute(s.db, d, s.admin.id, "return", "Checked the photos.", Date.now(), s.rider.id, payer);
  const o = getOrder(s.db, orderId)!;
  confirmReturnToSeller(s.db, orderId, s.rider.id, { method: "code", code: o.return_code!, recipientName: "Seller" });
  runEscrowTimers(s.db);
  return { ...s, orderId, o: getOrder(s.db, orderId)! };
}

const strikes = (db: DatabaseSync, id: number) => (db.prepare(`SELECT strikes FROM users WHERE id = ?`).get(id) as { strikes: number }).strikes;

test("returns: seller at fault pays the trip, gets a strike, and it comes out of their next payout", () => {
  const { db, seller, buyer, rider, orderId, o } = upheldReturn("seller");
  assert.equal(o.status, "refunded");
  assert.equal(getRefundForOrder(db, orderId)!.amount_cents, o.total_cents, "winner refunded in full");
  assert.equal(strikes(db, seller.id), 1);
  assert.equal(chargesOwed(db, seller.id), o.return_fee_cents);
  // The seller's next sale pays out less what they owe.
  const next = paidOrder(db, seller.id, buyer.id);
  deliver(db, next, rider.id);
  acceptItem(db, next, buyer.id);
  const n2 = getOrder(db, next)!;
  assert.equal(getPayoutForOrder(db, next)!.amount_cents, saleSplit(n2).seller - o.return_fee_cents);
  assert.equal(chargesOwed(db, seller.id), 0);
});

test("returns: winner at fault pays the trip from their refund; split halves it", () => {
  const b = upheldReturn("buyer");
  assert.equal(getRefundForOrder(b.db, b.orderId)!.amount_cents, b.o.total_cents - b.o.return_fee_cents);
  assert.equal(chargesOwed(b.db, b.seller.id), 0);
  assert.equal(strikes(b.db, b.seller.id), 0);
  const s = upheldReturn("split");
  const half = Math.floor(s.o.return_fee_cents / 2);
  assert.equal(getRefundForOrder(s.db, s.orderId)!.amount_cents, s.o.total_cents - half);
  assert.equal(chargesOwed(s.db, s.seller.id), s.o.return_fee_cents - half);
});

test("riders: paid a share of the fee per confirmed delivery, a fixed amount per accepted attempt, and for the return", () => {
  const { db, seller, buyer, rider, admin } = setup();
  const orderId = paidOrder(db, seller.id, buyer.id);
  assignCourier(db, orderId, rider.id, "");
  assert.throws(
    () => confirmDeliveryByPartner(db, orderId, rider.id, { method: "code", code: getOrder(db, orderId)!.delivery_code!, recipientName: "Kofi", photoPath: "h.jpg" }),
    /collected/
  );
  assert.throws(() => confirmPickup(db, orderId, rider.id, null), /photo/);
  confirmPickup(db, orderId, rider.id, "pickup.jpg");
  assert.equal(owedTo(db, rider.id), 0, "nothing earned at pickup");
  const t = Date.now();
  for (let i = 0; i < 3; i++)
    recordFailedAttempt(db, orderId, rider.id, { note: "Nobody home", photoPath: `a${i}.jpg`, lat: 5.6, lng: -0.2, accuracyM: 20 }, t + i * 5 * HOUR);
  assert.equal(owedTo(db, rider.id), 0, "attempts are paid only once Bidwell accepts them");
  reviewFailedAttempts(db, orderId, true, "", t + 11 * HOUR);
  assert.equal(owedTo(db, rider.id), 3 * 1_000, "GHS 10 per accepted attempt");
  const o = getOrder(db, orderId)!;
  confirmReturnToSeller(db, orderId, rider.id, { method: "code", code: o.return_code!, recipientName: "Seller" });
  assert.equal(owedTo(db, rider.id), 3_000 + Math.round(o.return_fee_cents * 0.85));

  const second = paidOrder(db, seller.id, buyer.id);
  deliver(db, second, rider.id);
  const before = owedTo(db, rider.id);
  assert.equal(before, 3_000 + Math.round(o.return_fee_cents * 0.85) + Math.round(getOrder(db, second)!.delivery_fee_cents * 0.85));
  assert.equal(markRiderPaid(db, rider.id), before);
  assert.equal(owedTo(db, rider.id), 0);
  assert.ok(earningsFor(db, rider.id).every((e) => e.status === "paid"));
  void admin;
});

test("riders: an item damaged between pickup and handover is refunded, the seller is paid, the rider is charged", () => {
  const { db, seller, buyer, rider, admin } = setup();
  const orderId = paidOrder(db, seller.id, buyer.id);
  deliver(db, orderId, rider.id);
  const d = openDispute(db, orderId, buyer.id, "Item arrived damaged", "Screen cracked, it was fine in the pickup photo.");
  resolveDispute(db, d, admin.id, "transit_damage", "Pickup photo shows no crack.");
  const o = getOrder(db, orderId)!;
  assert.equal(o.status, "refunded");
  assert.equal(getRefundForOrder(db, orderId)!.amount_cents, o.total_cents);
  assert.equal(getPayoutForOrder(db, orderId)!.amount_cents, saleSplit(o).seller);
  assert.equal(owedTo(db, rider.id), Math.round(o.delivery_fee_cents * 0.85) - o.amount_cents, "rider owes the sale price, less what they earned");
  assert.equal(markRiderPaid(db, rider.id), 0, "nothing to pay while they owe");
});

test("expensive items need a registered, insured courier company", () => {
  const { db, seller, buyer, rider } = setup();
  const pricey = paidOrder(db, seller.id, buyer.id, 250_000); // GHS 2,500
  assert.throws(() => assignCourier(db, pricey, rider.id, ""), /insured/);
  const company = member(db, "Courier");
  addDeliveryPartner(db, company.email, "Insured Couriers Ltd", true);
  assignCourier(db, pricey, company.id, "");
  assert.equal(getOrder(db, pricey)!.courier_id, company.id);
  // A cheap item can go with anyone.
  const cheap = paidOrder(db, seller.id, buyer.id, 10_000);
  assignCourier(db, cheap, rider.id, "");
});
