/** Tests for the loophole fixes: each one tries the trick and checks it no longer works. */
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { getDb, type DatabaseSync } from "../src/lib/db.ts";
import { registerUser, checkLock, recordFailure } from "../src/lib/users.ts";
import {
  AuctionError,
  BigBidError,
  addDeliveryPartner,
  applyPaymentResult,
  assignCourier,
  confirmPickup,
  closeDueAuctions,
  confirmDeliveryByPartner,
  confirmReturnToSeller,
  createAuction,
  createPayment,
  getAuction,
  getOrder,
  getOrderForAuction,
  hasContactDetails,
  markReadyForCollection,
  placeBid,
  recordFailedAttempt,
  setShippingAddress,
} from "../src/lib/auctions.ts";
import {
  declineSecondChance,
  getPayoutAccount,
  getRefundForOrder,
  isAdminUser,
  openDispute,
  processPayouts,
  resolveDispute,
  runEscrowTimers,
  saleSplit,
  savePayoutAccount,
  getPayoutForOrder,
} from "../src/lib/escrow.ts";
import { assertVerified, markVerifiedForTesting, submitIdCheck } from "../src/lib/verify.ts";
import { recordDevice } from "../src/lib/linked.ts";
import { sendNotifications } from "../src/lib/notify.ts";
import { issueCode, useCode } from "../src/lib/codes.ts";
import { liveProblems } from "../src/lib/config.ts";
import { addDaytimeHours, ANTI_SNIPE_MINUTES, MAX_STRIKES } from "../src/lib/rules.ts";
import { setDeliveryRate } from "../src/lib/delivery.ts";
import { BANDS, SIZES } from "../src/lib/places.ts";
import { demo } from "../src/lib/payments/demo.ts";

const HOUR = 3_600_000;
process.env.PLATFORM_FEE_PERCENT = "10";
delete process.env.FEE_BASE;

function freshDb() {
  return getDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "auction-loop-")), "t.db"));
}

let n = 0;
function member(db: DatabaseSync, name: string) {
  n++;
  const u = registerUser(db, `${name.toLowerCase()}${n}@example.com`, name, "password123");
  markVerifiedForTesting(db, u.id, `+23324${String(1_000_000 + n).slice(-7)}`);
  return u;
}

function listing(db: DatabaseSync, sellerId: number, t0: number, extra: Partial<Parameters<typeof createAuction>[1]> = {}) {
  return createAuction(
    db,
    { sellerId, title: "Lamp", description: "Works", category: "Other", condition: "Used - Good", imagePath: null,
      startingBidCents: 10_000, minIncrementCents: 500, endsAt: t0 + HOUR, pickupCity: "Accra", pickupRegion: "Greater Accra", ...extra },
    t0
  );
}

const addr = (city: string, region: string) => ({ name: "Kofi", phone: "0241234567", line1: "1 Ring Rd", city, region, country: "Ghana" });

/** A won, paid order with a delivery partner set up. */
function paid() {
  const db = freshDb();
  for (const s of SIZES) for (const b of BANDS) setDeliveryRate(db, s.value, b.value, 3_000);
  const seller = member(db, "Seller");
  const buyer = member(db, "Buyer");
  const rider = member(db, "Rider");
  const admin = member(db, "Admin");
  addDeliveryPartner(db, rider.email, "Speedaf");
  const t0 = Date.now() - 2 * HOUR;
  const id = listing(db, seller.id, t0);
  placeBid(db, id, buyer.id, 10_000, t0 + 1);
  closeDueAuctions(db, t0 + HOUR);
  const o = getOrderForAuction(db, id)!;
  setShippingAddress(db, o.id, buyer.id, addr("Accra", "Greater Accra"));
  const p = createPayment(db, o.id, buyer.id, "demo", "GHS");
  applyPaymentResult(db, p.reference, { status: "success", amountCents: p.amount_cents, currency: "GHS" }, "demo");
  return { db, seller, buyer, rider, admin, orderId: o.id, auctionId: id };
}

test("3: changing the address after starting to pay can't be used to pay the old, smaller amount", () => {
  const db = freshDb();
  for (const s of SIZES) for (const [i, b] of BANDS.entries()) setDeliveryRate(db, s.value, b.value, 1_000 * (i + 1) * 10);
  const seller = member(db, "Seller");
  const buyer = member(db, "Buyer");
  const t0 = Date.now() - 2 * HOUR;
  const id = listing(db, seller.id, t0, { size: "xl" });
  placeBid(db, id, buyer.id, 10_000, t0 + 1);
  closeDueAuctions(db, t0 + HOUR);
  const o = getOrderForAuction(db, id)!;
  setShippingAddress(db, o.id, buyer.id, addr("Accra", "Greater Accra"));
  const cheap = createPayment(db, o.id, buyer.id, "paystack", "GHS");
  setShippingAddress(db, o.id, buyer.id, addr("Bolgatanga", "Upper East"));
  const r = applyPaymentResult(db, cheap.reference, { status: "success", amountCents: cheap.amount_cents, currency: "GHS" }, "Paystack");
  assert.equal(r.outcome, "mismatch");
  assert.equal(getOrder(db, o.id)!.status, "awaiting_payment");
  const flagged = db.prepare(`SELECT mismatch FROM payments WHERE reference = ?`).get(cheap.reference) as { mismatch: number };
  assert.equal(flagged.mismatch, 1, "flagged so Bidwell gives the money back");
  // A fresh checkout for the new total works.
  const right = createPayment(db, o.id, buyer.id, "paystack", "GHS");
  assert.equal(right.amount_cents, getOrder(db, o.id)!.total_cents);
  assert.equal(applyPaymentResult(db, right.reference, { status: "success", amountCents: right.amount_cents, currency: "GHS" }, "Paystack").outcome, "paid");
});

test("11: the fee is 10% of the winning bid, not of delivery", () => {
  const split = saleSplit({ amount_cents: 2_000, total_cents: 32_000, delivery_fee_cents: 30_000 });
  assert.deepEqual(split, { total: 32_000, fee: 200, delivery: 30_000, seller: 1_800 });
  process.env.FEE_BASE = "total";
  try {
    assert.equal(saleSplit({ amount_cents: 2_000, total_cents: 32_000, delivery_fee_cents: 30_000 }).fee, 3_200);
  } finally {
    delete process.env.FEE_BASE;
  }
});

test("14: a bid in the last minutes pushes the end time back", () => {
  const db = freshDb();
  const seller = member(db, "Seller");
  const a = member(db, "Ama");
  const t0 = Date.now();
  const id = listing(db, seller.id, t0);
  placeBid(db, id, a.id, 10_000, t0 + HOUR - 30_000);
  assert.equal(getAuction(db, id)!.ends_at, t0 + HOUR - 30_000 + ANTI_SNIPE_MINUTES * 60_000);
  assert.equal(closeDueAuctions(db, t0 + HOUR), 0, "still open at the original end");
});

test("7: very large bids need confirming", () => {
  const db = freshDb();
  const seller = member(db, "Seller");
  const a = member(db, "Ama");
  const t0 = Date.now();
  const id = listing(db, seller.id, t0);
  assert.throws(() => placeBid(db, id, a.id, 10_000_000, t0 + 1), BigBidError);
  placeBid(db, id, a.id, 10_000_000, t0 + 1, { confirmBig: true });
  assert.equal(getAuction(db, id)!.current_bid_cents, 10_000_000);
});

test("8: accounts linked by device, payout account or address can't bid on each other", () => {
  const db = freshDb();
  const seller = member(db, "Seller");
  const friend = member(db, "Friend");
  const stranger = member(db, "Stranger");
  const t0 = Date.now();
  const id = listing(db, seller.id, t0);
  recordDevice(db, seller.id, "device-aaaaaaaaaaaaaaaa", null);
  recordDevice(db, friend.id, "device-aaaaaaaaaaaaaaaa", null);
  assert.throws(() => placeBid(db, id, friend.id, 10_000, t0 + 1), /linked to the seller's \(same device\)/);
  const momo = { method: "mobile_money" as const, bankCode: "MTN", bankName: "MTN", accountNumber: "0241112222", accountName: "X" };
  savePayoutAccount(db, seller.id, momo);
  savePayoutAccount(db, stranger.id, momo);
  assert.throws(() => placeBid(db, id, stranger.id, 10_000, t0 + 1), /same payout account/);
});

test("9: listings can't carry phone numbers, emails or links", () => {
  for (const bad of ["Call 024 123 4567", "WhatsApp me", "me@mail.com", "see www.example.com", "+233 24 1234567"])
    assert.ok(hasContactDetails(bad), bad);
  for (const ok of ["iPhone 12, 128GB", "Battery holds 4 hours", "Size 42 shoes", "Model 2019"]) assert.ok(!hasContactDetails(ok), ok);
  const db = freshDb();
  const seller = member(db, "Seller");
  assert.throws(() => listing(db, seller.id, Date.now(), { description: "Call me on 0241234567" }), /phone numbers/);
});

test("7: a winner who doesn't pay gets a strike and the runner-up gets an offer", () => {
  const db = freshDb();
  const seller = member(db, "Seller");
  const first = member(db, "First");
  const second = member(db, "Second");
  const t0 = Date.now() - 100 * HOUR;
  const id = listing(db, seller.id, t0);
  placeBid(db, id, second.id, 10_000, t0 + 1);
  placeBid(db, id, first.id, 12_000, t0 + 2);
  closeDueAuctions(db, t0 + HOUR);
  const o = getOrderForAuction(db, id)!;
  assert.equal(o.buyer_id, first.id);
  assert.ok(o.pay_by);
  runEscrowTimers(db, o.pay_by! - 1);
  assert.equal(getOrder(db, o.id)!.buyer_id, first.id, "not before the deadline");
  runEscrowTimers(db, o.pay_by!);
  const offered = getOrder(db, o.id)!;
  assert.equal(offered.buyer_id, second.id);
  assert.equal(offered.amount_cents, 10_000, "at the runner-up's own bid");
  assert.equal(offered.offer_round, 1);
  assert.equal(offered.status, "awaiting_address");
  assert.equal((db.prepare(`SELECT strikes FROM users WHERE id = ?`).get(first.id) as { strikes: number }).strikes, 1);
  // The runner-up can say no without a strike.
  declineSecondChance(db, o.id, second.id);
  assert.equal(getOrder(db, o.id)!.status, "cancelled");
  assert.equal((db.prepare(`SELECT strikes FROM users WHERE id = ?`).get(second.id) as { strikes: number }).strikes, 0);
});

test("7: enough strikes stop an account bidding", () => {
  const db = freshDb();
  const u = member(db, "Ama");
  db.prepare(`UPDATE users SET strikes = ? WHERE id = ?`).run(MAX_STRIKES, u.id);
  assert.throws(() => assertVerified(db, u.id, "bid"), /strikes/);
});

test("12: a seller who never has the item ready: winner refunded in full, seller gets a strike", () => {
  const { db, seller, orderId } = paid();
  const o = getOrder(db, orderId)!;
  assert.ok(o.ship_by);
  runEscrowTimers(db, o.ship_by!);
  assert.equal(getOrder(db, orderId)!.status, "refunded");
  assert.equal(getRefundForOrder(db, orderId)!.amount_cents, o.total_cents);
  assert.equal((db.prepare(`SELECT strikes FROM users WHERE id = ?`).get(seller.id) as { strikes: number }).strikes, 1);
});

test("12: once the seller says it's ready, the deadline no longer applies", () => {
  const { db, seller, orderId } = paid();
  markReadyForCollection(db, orderId, seller.id);
  runEscrowTimers(db, Date.now() + 30 * 24 * HOUR);
  assert.equal(getOrder(db, orderId)!.status, "paid");
});

test("6: an upheld 'not as described' report refunds in full only after the item is back with the seller", () => {
  const { db, seller, buyer, rider, admin, orderId } = paid();
  assignCourier(db, orderId, rider.id, "");
  confirmPickup(db, orderId, rider.id, "pickup.jpg");
  const o = getOrder(db, orderId)!;
  confirmDeliveryByPartner(db, orderId, rider.id, { method: "code", code: o.delivery_code!, recipientName: "Kofi", photoPath: "hand.jpg" });
  const d = openDispute(db, orderId, buyer.id, "Item not as described", "It's a different model from the photos.", Date.now(), ["p1.jpg"]);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM dispute_photos WHERE dispute_id = ?`).get(d) as { n: number }).n, 1);
  assert.throws(() => resolveDispute(db, d, admin.id, "return", "Not as described.", Date.now(), seller.id), /delivery partner|buyer or seller/);
  resolveDispute(db, d, admin.id, "return", "Not as described.", Date.now(), rider.id);
  const back = getOrder(db, orderId)!;
  assert.equal(back.status, "returning");
  assert.equal(back.return_kind, "dispute");
  runEscrowTimers(db);
  assert.equal(getRefundForOrder(db, orderId), undefined, "no refund while the buyer still has the item");
  confirmReturnToSeller(db, orderId, rider.id, { method: "code", code: back.return_code!, recipientName: "Seller" });
  runEscrowTimers(db);
  assert.equal(getOrder(db, orderId)!.status, "refunded");
  assert.equal(getRefundForOrder(db, orderId)!.amount_cents, back.total_cents, "full refund");
});

test("13: one person can't open a second account with a different ID", () => {
  const db = freshDb();
  const a = member(db, "Ama");
  const b = member(db, "Ama2");
  db.prepare(`UPDATE users SET id_status = 'none' WHERE id IN (?, ?)`).run(a.id, b.id);
  const photos = { frontPath: "f.jpg", backPath: "b.jpg", selfiePath: "s.jpg" };
  submitIdCheck(db, a.id, { docType: "ghana_card", docNumber: "GHA-123456789-0", fullName: "Ama Kofi Mensah", dateOfBirth: "1990-01-01", ...photos });
  assert.throws(
    () => submitIdCheck(db, b.id, { docType: "passport", docNumber: "G1234567", fullName: "MENSAH Ama Kofi", dateOfBirth: "1990-01-01", ...photos }),
    /one account/
  );
});

test("15: changing payout details holds payouts for a day and texts the owner", async () => {
  const { db, seller, buyer, rider, orderId } = paid();
  const momo = { method: "mobile_money" as const, bankCode: "MTN", bankName: "MTN", accountNumber: "0241112222", accountName: "Seller" };
  savePayoutAccount(db, seller.id, momo);
  assert.equal(getPayoutAccount(db, seller.id)!.hold_until, null, "first set-up isn't held");
  savePayoutAccount(db, seller.id, { ...momo, accountNumber: "0249999999" });
  const hold = getPayoutAccount(db, seller.id)!.hold_until!;
  assert.ok(hold > Date.now());
  const texts = db.prepare(`SELECT phone, body FROM notifications WHERE body LIKE '%payouts for this account%'`).all() as { phone: string }[];
  assert.ok(texts.some((t) => t.phone === "0241112222"), "the old mobile money number is told");
  // Complete the sale; the payout waits for the hold.
  assignCourier(db, orderId, rider.id, "");
  confirmPickup(db, orderId, rider.id, "pickup.jpg");
  confirmDeliveryByPartner(db, orderId, rider.id, { method: "code", code: getOrder(db, orderId)!.delivery_code!, recipientName: "Kofi", photoPath: "hand.jpg" });
  const { acceptItem } = await import("../src/lib/escrow.ts");
  acceptItem(db, orderId, buyer.id);
  process.env.PAYMENTS_DEMO = "1";
  assert.equal((await processPayouts(db, demo)).sent, 0);
  assert.equal((await processPayouts(db, demo, hold)).sent, 1);
  assert.equal(getPayoutForOrder(db, orderId)!.status, "paid");
});

test("4: admins need a confirmed email and phone, on ADMIN_PHONES when it's set", () => {
  const before = { e: process.env.ADMIN_EMAILS, p: process.env.ADMIN_PHONES };
  process.env.ADMIN_EMAILS = "boss@example.com";
  try {
    delete process.env.ADMIN_PHONES;
    const ok = { email: "boss@example.com", email_verified_at: 1, phone: "+233241234567", phone_verified_at: 1 };
    assert.ok(isAdminUser(ok));
    assert.ok(!isAdminUser({ ...ok, email_verified_at: null }), "unconfirmed email isn't enough");
    assert.ok(!isAdminUser({ ...ok, phone_verified_at: null }), "unconfirmed phone isn't enough");
    process.env.ADMIN_PHONES = "0241234567";
    assert.ok(!isAdminUser({ email: "boss@example.com", email_verified_at: 1 }), "email alone isn't enough");
    assert.ok(isAdminUser(ok));
    assert.ok(!isAdminUser({ ...ok, phone: "+233200000000" }), "phone must be on ADMIN_PHONES");
    assert.ok(!isAdminUser({ ...ok, email: "other@example.com" }));
  } finally {
    process.env.ADMIN_EMAILS = before.e ?? "";
    if (before.p === undefined) delete process.env.ADMIN_PHONES;
    else process.env.ADMIN_PHONES = before.p;
  }
});

test("4: repeated wrong passwords lock the account for a while", () => {
  const db = freshDb();
  const t = Date.now();
  for (let i = 0; i < 4; i++) recordFailure(db, "login:x", 5, 15 * 60_000, t);
  assert.equal(checkLock(db, "login:x", t), null);
  recordFailure(db, "login:x", 5, 15 * 60_000, t);
  assert.match(checkLock(db, "login:x", t)!, /Wait 15 minutes/);
  assert.equal(checkLock(db, "login:x", t + 15 * 60_000 + 1), null);
});

test("4: texted codes work once, expire and allow few tries", () => {
  const db = freshDb();
  const code = issueCode(db, "reset", "a@example.com", { userId: 7 });
  assert.throws(() => issueCode(db, "reset", "a@example.com"), /Wait/);
  assert.throws(() => useCode(db, "reset", "a@example.com", code === "000000" ? "111111" : "000000"), /isn't right/);
  assert.deepEqual(useCode(db, "reset", "a@example.com", code), { userId: 7 });
  assert.throws(() => useCode(db, "reset", "a@example.com", code), /Ask for a code/);
  const c2 = issueCode(db, "admin", "tok", null, 0);
  assert.throws(() => useCode(db, "admin", "tok", c2, 11 * 60_000), /expired/);
});

test("5: live mode lists every unsafe setting", () => {
  const problems = liveProblems({ PAYMENTS_DEMO: "1", SMS_PROVIDER: "demo" } as unknown as NodeJS.ProcessEnv);
  for (const k of ["PAYMENTS_DEMO", "PAYSTACK_SECRET_KEY", "SMS_PROVIDER", "EMAIL_PROVIDER", "CRON_SECRET", "ADMIN_EMAILS", "ADMIN_PHONES", "APP_URL"])
    assert.ok(problems.some((p) => p.startsWith(k)), k);
  assert.deepEqual(
    liveProblems({
      PAYMENTS_DEMO: "0", PAYSTACK_SECRET_KEY: "sk_live_x", SMS_PROVIDER: "hubtel", HUBTEL_CLIENT_ID: "a", HUBTEL_CLIENT_SECRET: "b",
      EMAIL_PROVIDER: "smtp", SMTP_HOST: "mail.example", SMTP_USER: "no-reply@example", SMTP_PASS: "x",
      CRON_SECRET: "0123456789abcdef", ADMIN_EMAILS: "a@b.c", ADMIN_PHONES: "0241234567", APP_URL: "https://bidwell.example",
    } as unknown as NodeJS.ProcessEnv),
    []
  );
});

test("10: the check period only counts daytime hours", () => {
  const at = (h: number, m = 0) => Date.UTC(2026, 11, 14, h, m);
  assert.equal(addDaytimeHours(at(9), 6), at(15));
  assert.equal(addDaytimeHours(at(23), 6), at(7) + 24 * HOUR + 6 * HOUR, "delivered at night: counts from 07:00");
  assert.equal(addDaytimeHours(at(19), 6), at(7) + 24 * HOUR + 4 * HOUR, "2 hours today, 4 tomorrow");
});

test("texts are queued, sent once, and members without a verified phone are skipped", async () => {
  const { db, buyer } = paid();
  const sent: string[] = [];
  const sms = { name: "t", send: async (to: string) => (sent.push(to), { ok: true as const }) };
  await sendNotifications(db, sms);
  const first = sent.length;
  assert.ok(first > 0);
  assert.ok(sent.includes(db.prepare(`SELECT phone FROM users WHERE id = ?`).get(buyer.id)!.phone as string));
  await sendNotifications(db, sms);
  assert.equal(sent.length, first, "nothing is sent twice");
  const unverified = registerUser(db, "nophone@example.com", "No Phone", "password123");
  const { notify } = await import("../src/lib/notify.ts");
  notify(db, unverified.id, "hello");
  assert.equal((db.prepare(`SELECT status FROM notifications WHERE user_id = ?`).get(unverified.id) as { status: string }).status, "skipped");
});

test("couriers can't bid or sell", () => {
  const db = freshDb();
  const r = member(db, "Rider");
  addDeliveryPartner(db, r.email, "Speedaf");
  assert.throws(() => assertVerified(db, r.id, "bid"), AuctionError);
});

test("2: a failed attempt must be near the winner's map pin", () => {
  const { db, buyer, rider, orderId } = paid();
  db.prepare(`UPDATE orders SET status = 'awaiting_payment' WHERE id = ?`).run(orderId);
  setShippingAddress(db, orderId, buyer.id, { ...addr("Accra", "Greater Accra"), lat: 5.6037, lng: -0.187 });
  db.prepare(`UPDATE orders SET status = 'paid' WHERE id = ?`).run(orderId);
  assignCourier(db, orderId, rider.id, "");
  confirmPickup(db, orderId, rider.id, "pickup.jpg");
  const far = { note: "Nobody home", photoPath: "x.jpg", lat: 5.65, lng: -0.187, accuracyM: 10 };
  assert.throws(() => recordFailedAttempt(db, orderId, rider.id, far), /map pin/);
  assert.equal(recordFailedAttempt(db, orderId, rider.id, { ...far, lat: 5.6039 }), 1);
});
