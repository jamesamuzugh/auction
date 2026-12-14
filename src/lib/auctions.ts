import type { DatabaseSync } from "./db.ts";
import crypto from "node:crypto";
import { tx } from "./db.ts";
import { formatMoney } from "./money.ts";
import { quoteDelivery } from "./delivery.ts";
import { SIZES } from "./places.ts";
import {
  ANTI_SNIPE_MINUTES,
  BIG_BID_MULTIPLE,
  dispatchDeadlineHours,
  hoursText,
  insuredCourierAbove,
  MAX_AUCTION_DAYS,
  MAX_CODE_ATTEMPTS,
  MAX_DELIVERY_ATTEMPTS,
  MAX_DISTANCE_FROM_PIN_M,
  MAX_GPS_ACCURACY_M,
  MIN_HOURS_BETWEEN_ATTEMPTS,
  paymentDeadlineHours,
  releaseTimeFor,
} from "./rules.ts";
import { cancelScheduled, notify } from "./notify.ts";
import { linkedToSeller } from "./linked.ts";
import { earnAttempts, earnDelivery, earnReturn } from "./riders.ts";

export { MAX_CODE_ATTEMPTS, MAX_DELIVERY_ATTEMPTS } from "./rules.ts";

export { formatMoney, parseMoney, CURRENCY } from "./money.ts";

export type Auction = {
  id: number;
  seller_id: number;
  seller_name: string;
  title: string;
  description: string;
  category: string;
  condition: string;
  image_path: string | null;
  size: string;
  pickup_city: string | null;
  pickup_region: string | null;
  starting_bid_cents: number;
  min_increment_cents: number;
  current_bid_cents: number | null;
  current_bidder_id: number | null;
  current_bidder_name: string | null;
  bid_count: number;
  starts_at: number;
  ends_at: number;
  status: "active" | "ended" | "cancelled";
  winner_id: number | null;
  created_at: number;
};

export type Bid = {
  id: number;
  auction_id: number;
  user_id: number;
  bidder_name: string;
  amount_cents: number;
  created_at: number;
};

export type OrderStatus =
  | "awaiting_address"
  | "awaiting_payment"
  | "paid"
  | "shipped"
  | "delivered"
  | "returning"
  | "returned"
  | "disputed"
  | "completed"
  | "refunded"
  | "cancelled";

export type Order = {
  id: number;
  auction_id: number;
  auction_title: string;
  image_path: string | null;
  buyer_id: number;
  buyer_name: string;
  buyer_email: string;
  seller_id: number;
  seller_name: string;
  amount_cents: number;
  delivery_fee_cents: number;
  total_cents: number;
  return_fee_cents: number;
  return_code: string | null;
  returned_at: number | null;
  status: OrderStatus;
  ship_name: string | null;
  ship_phone: string | null;
  ship_line1: string | null;
  ship_line2: string | null;
  ship_city: string | null;
  ship_region: string | null;
  ship_postal: string | null;
  ship_country: string | null;
  carrier: string | null;
  tracking_number: string | null;
  escrow_status: "none" | "held" | "frozen" | "released" | "refunded";
  shipped_at: number | null;
  courier_id: number | null;
  courier_name: string | null;
  delivery_code: string | null;
  delivery_code_attempts: number;
  delivery_method: "code" | "signature" | "admin" | null;
  delivery_recipient: string | null;
  delivery_signature: string | null;
  accepted_at: number | null;
  delivered_at: number | null;
  release_at: number | null;
  created_at: number;
  updated_at: number;
  auction_category: string;
  pay_by: number | null;
  ship_by: number | null;
  ready_at: number | null;
  offer_round: number;
  ship_lat: number | null;
  ship_lng: number | null;
  delivery_photo: string | null;
  delivery_review: "pending" | "approved" | null;
  return_kind: "failed_delivery" | "dispute" | null;
  pickup_photo: string | null;
  picked_up_at: number | null;
  return_paid_by: "seller" | "buyer" | "split" | null;
};

export class AuctionError extends Error {}

export const CATEGORIES = [
  "Electronics",
  "Phones & Tablets",
  "Computers",
  "Furniture",
  "Home & Kitchen",
  "Fashion",
  "Vehicles & Parts",
  "Books",
  "Sports & Outdoors",
  "Toys & Games",
  "Collectibles",
  "Other",
];

export const CONDITIONS = ["Used - Like new", "Used - Good", "Used - Fair", "For parts / not working", "New"];

const AUCTION_SELECT = `
  SELECT a.*, s.name AS seller_name, b.name AS current_bidder_name
  FROM auctions a
  JOIN users s ON s.id = a.seller_id
  LEFT JOIN users b ON b.id = a.current_bidder_id`;

export { minimumNextBid } from "./money.ts";
import { minimumNextBid } from "./money.ts";

export type NewAuction = {
  sellerId: number;
  title: string;
  description: string;
  category: string;
  condition: string;
  imagePath: string | null;
  /** small | medium | large | xl. Defaults to medium. */
  size?: string;
  /** Where the delivery partner collects the item. Used to price delivery. */
  pickupCity?: string;
  pickupRegion?: string;
  startingBidCents: number;
  minIncrementCents: number;
  endsAt: number;
};

/**
 * True if the text looks like it carries a way to reach someone off Bidwell: a phone number,
 * an email address, a web link or a WhatsApp/Telegram/Instagram handle.
 */
export function hasContactDetails(text: string): boolean {
  const digits = text.replace(/[\s\-().]/g, "");
  if (/\d{9,}/.test(digits)) return true;
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text)) return true;
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|gh|net|org|me|ly|io)\b)/i.test(text)) return true;
  if (/\b(whats\s?app|telegram|wa\.me|instagram|snapchat|call me|text me)\b/i.test(text)) return true;
  return false;
}

export function createAuction(db: DatabaseSync, input: NewAuction, now = Date.now()): number {
  if (!input.title.trim()) throw new AuctionError("Give the item a title.");
  if (!input.description.trim()) throw new AuctionError("Add a description.");
  if (hasContactDetails(input.title) || hasContactDetails(input.description))
    throw new AuctionError("Listings can't include phone numbers, emails, links or social handles. Buyers and sellers deal through Bidwell so both stay protected.");
  if (!Number.isInteger(input.startingBidCents) || input.startingBidCents <= 0)
    throw new AuctionError("Starting bid must be more than zero.");
  if (!Number.isInteger(input.minIncrementCents) || input.minIncrementCents <= 0)
    throw new AuctionError("Minimum increment must be more than zero.");
  if (input.endsAt <= now + 60_000) throw new AuctionError("The auction must stay open for at least a minute.");
  if (input.endsAt > now + MAX_AUCTION_DAYS * 86_400_000) throw new AuctionError(`Auctions can run for at most ${MAX_AUCTION_DAYS} days.`);
  const size = input.size ?? "medium";
  if (!SIZES.some((s) => s.value === size)) throw new AuctionError("Choose the item's size.");

  const r = db
    .prepare(
      `INSERT INTO auctions (seller_id, title, description, category, condition, image_path, size, pickup_city, pickup_region,
         starting_bid_cents, min_increment_cents, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.sellerId,
      input.title.trim(),
      input.description.trim(),
      input.category,
      input.condition,
      input.imagePath,
      size,
      input.pickupCity?.trim() || null,
      input.pickupRegion?.trim() || null,
      input.startingBidCents,
      input.minIncrementCents,
      now,
      input.endsAt,
      now
    );
  return Number(r.lastInsertRowid);
}

/**
 * Closes every active auction whose end time has passed. The highest bidder wins and an order
 * is opened for them. Safe to call often: it only touches auctions that are due.
 */
export function closeDueAuctions(db: DatabaseSync, now = Date.now()): number {
  const due = db
    .prepare(`SELECT id FROM auctions WHERE status = 'active' AND ends_at <= ?`)
    .all(now) as { id: number }[];
  for (const { id } of due) {
    tx(db, () => {
      const a = db.prepare(`SELECT * FROM auctions WHERE id = ? AND status = 'active'`).get(id) as
        | Auction
        | undefined;
      if (!a) return;
      db.prepare(`UPDATE auctions SET status = 'ended', winner_id = ? WHERE id = ?`).run(a.current_bidder_id, id);
      if (a.current_bidder_id != null && a.current_bid_cents != null) {
        const o = db
          .prepare(
            // Delivery is priced once the winner gives an address (see setShippingAddress).
            `INSERT OR IGNORE INTO orders (auction_id, buyer_id, seller_id, amount_cents, delivery_fee_cents, total_cents, return_fee_cents, pay_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`
          )
          .run(id, a.current_bidder_id, a.seller_id, a.current_bid_cents, a.current_bid_cents, payByFrom(now), now, now);
        if (o.changes) {
          const orderId = Number(o.lastInsertRowid);
          db.prepare(`INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)`).run(
            orderId,
            "awaiting_address",
            `Auction won. The winner has ${hoursText(paymentDeadlineHours())} to add an address and pay.`,
            now
          );
          notify(
            db,
            a.current_bidder_id,
            `Bidwell: you won "${a.title}" for ${formatMoney(a.current_bid_cents)}. Add your address and pay within ${hoursText(paymentDeadlineHours())} (order #${orderId}) or it goes to the next bidder.`,
            now
          );
          notify(db, a.seller_id, `Bidwell: "${a.title}" sold for ${formatMoney(a.current_bid_cents)}. Don't hand it over until the order shows Paid (order #${orderId}).`, now);
        }
      }
    });
  }
  return due.length;
}

/** The payment deadline for an order opened (or re-offered) at `now`. */
export function payByFrom(now: number): number {
  return now + paymentDeadlineHours() * 3_600_000;
}

export class BigBidError extends AuctionError {}

export function placeBid(
  db: DatabaseSync,
  auctionId: number,
  userId: number,
  amountCents: number,
  now = Date.now(),
  opts: { confirmBig?: boolean } = {}
): Auction {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new AuctionError("Enter a valid bid amount.");
  closeDueAuctions(db, now);
  tx(db, () => {
    const a = db.prepare(`SELECT * FROM auctions WHERE id = ?`).get(auctionId) as Auction | undefined;
    if (!a) throw new AuctionError("That auction doesn't exist.");
    if (a.status !== "active" || a.ends_at <= now) throw new AuctionError("This auction has closed.");
    if (a.seller_id === userId) throw new AuctionError("You can't bid on your own listing.");
    if (a.current_bidder_id === userId) throw new AuctionError("You're already the highest bidder.");
    const min = minimumNextBid(a);
    if (amountCents < min) throw new AuctionError(`Your bid must be at least ${formatMoney(min)}.`);
    if (amountCents > min * BIG_BID_MULTIPLE && !opts.confirmBig)
      throw new BigBidError(
        `${formatMoney(amountCents)} is more than ${BIG_BID_MULTIPLE} times the lowest bid allowed (${formatMoney(min)}). If you win you must pay it. Tick "I mean this amount" and bid again to confirm.`
      );
    const link = linkedToSeller(db, userId, a.seller_id);
    if (link) throw new AuctionError(`You can't bid on this listing: your account is linked to the seller's (${link}). Contact Bidwell if this is a mistake.`);
    // Anti-sniping: a bid near the end gives everyone else time to answer it.
    const snipeMs = ANTI_SNIPE_MINUTES * 60_000;
    if (a.ends_at - now < snipeMs) db.prepare(`UPDATE auctions SET ends_at = ? WHERE id = ?`).run(now + snipeMs, auctionId);
    const outbid = a.current_bidder_id;
    db.prepare(`INSERT INTO bids (auction_id, user_id, amount_cents, created_at) VALUES (?, ?, ?, ?)`).run(
      auctionId,
      userId,
      amountCents,
      now
    );
    db.prepare(
      `UPDATE auctions SET current_bid_cents = ?, current_bidder_id = ?, bid_count = bid_count + 1 WHERE id = ?`
    ).run(amountCents, userId, auctionId);
    if (outbid != null && outbid !== userId) {
      notify(db, outbid, `Bidwell: you've been outbid on "${a.title}". The bid is now ${formatMoney(amountCents)}.`, now);
    }
  });
  return getAuction(db, auctionId)!;
}

export function getAuction(db: DatabaseSync, id: number): Auction | undefined {
  return db.prepare(`${AUCTION_SELECT} WHERE a.id = ?`).get(id) as Auction | undefined;
}

export function listAuctions(
  db: DatabaseSync,
  opts: { status?: "active" | "ended"; q?: string; category?: string; sort?: "ending" | "newest" | "price" } = {}
): Auction[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  where.push(`a.status = ?`);
  args.push(opts.status ?? "active");
  if (opts.q) {
    where.push(`(a.title LIKE ? OR a.description LIKE ?)`);
    args.push(`%${opts.q}%`, `%${opts.q}%`);
  }
  if (opts.category) {
    where.push(`a.category = ?`);
    args.push(opts.category);
  }
  const order =
    opts.sort === "newest"
      ? "a.created_at DESC"
      : opts.sort === "price"
        ? "COALESCE(a.current_bid_cents, a.starting_bid_cents) ASC"
        : opts.status === "ended"
          ? "a.ends_at DESC"
          : "a.ends_at ASC";
  return db
    .prepare(`${AUCTION_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 200`)
    .all(...args) as Auction[];
}

export function listBids(db: DatabaseSync, auctionId: number, limit = 50): Bid[] {
  return db
    .prepare(
      `SELECT b.*, u.name AS bidder_name FROM bids b JOIN users u ON u.id = b.user_id
       WHERE b.auction_id = ? ORDER BY b.amount_cents DESC, b.id DESC LIMIT ?`
    )
    .all(auctionId, limit) as Bid[];
}

export function auctionsBidOnBy(db: DatabaseSync, userId: number): (Auction & { my_max_cents: number })[] {
  return db
    .prepare(
      `${AUCTION_SELECT.replace("SELECT a.*", "SELECT a.*, m.my_max_cents")}
       JOIN (SELECT auction_id, MAX(amount_cents) AS my_max_cents FROM bids WHERE user_id = ? GROUP BY auction_id) m
         ON m.auction_id = a.id
       ORDER BY a.status = 'active' DESC, a.ends_at ASC`
    )
    .all(userId) as (Auction & { my_max_cents: number })[];
}

export function auctionsSoldBy(db: DatabaseSync, userId: number): (Auction & { order_id: number | null; order_status: OrderStatus | null })[] {
  return db
    .prepare(
      `${AUCTION_SELECT.replace("SELECT a.*", "SELECT a.*, o.id AS order_id, o.status AS order_status")}
       LEFT JOIN orders o ON o.auction_id = a.id
       WHERE a.seller_id = ? ORDER BY a.status = 'active' DESC, a.ends_at DESC`
    )
    .all(userId) as (Auction & { order_id: number | null; order_status: OrderStatus | null })[];
}

export function cancelAuction(db: DatabaseSync, auctionId: number, userId: number) {
  const a = getAuction(db, auctionId);
  if (!a || a.seller_id !== userId) throw new AuctionError("Only the seller can cancel this listing.");
  if (a.status !== "active") throw new AuctionError("This auction is already closed.");
  if (a.bid_count > 0) throw new AuctionError("Listings with bids can't be cancelled.");
  db.prepare(`UPDATE auctions SET status = 'cancelled' WHERE id = ?`).run(auctionId);
}

/* ---------------------------------- Orders ---------------------------------- */

const ORDER_SELECT = `
  SELECT o.*, a.title AS auction_title, a.image_path, a.category AS auction_category, bu.name AS buyer_name, bu.email AS buyer_email,
         se.name AS seller_name, COALESCE(co.company, co.name) AS courier_name
  FROM orders o
  JOIN auctions a ON a.id = o.auction_id
  JOIN users bu ON bu.id = o.buyer_id
  JOIN users se ON se.id = o.seller_id
  LEFT JOIN users co ON co.id = o.courier_id`;

export function getOrder(db: DatabaseSync, id: number): Order | undefined {
  return db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(id) as Order | undefined;
}

export function getOrderForAuction(db: DatabaseSync, auctionId: number): Order | undefined {
  return db.prepare(`${ORDER_SELECT} WHERE o.auction_id = ?`).get(auctionId) as Order | undefined;
}

export function ordersForBuyer(db: DatabaseSync, userId: number): Order[] {
  return db.prepare(`${ORDER_SELECT} WHERE o.buyer_id = ? ORDER BY o.created_at DESC`).all(userId) as Order[];
}

export function orderEvents(db: DatabaseSync, orderId: number) {
  return db
    .prepare(`SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC`)
    .all(orderId) as { status: OrderStatus; note: string | null; created_at: number }[];
}

export type ShippingAddress = {
  name: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  region: string;
  postal?: string;
  country: string;
  /** Optional map pin from the winner's phone, so failed-attempt locations can be checked. */
  lat?: number | null;
  lng?: number | null;
};

export function setStatus(db: DatabaseSync, orderId: number, status: OrderStatus, note: string, now: number) {
  db.prepare(`UPDATE orders SET status = ?, updated_at = ? WHERE id = ?`).run(status, now, orderId);
  db.prepare(`INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)`).run(
    orderId,
    status,
    note,
    now
  );
}

function validPin(lat: number | null | undefined, lng: number | null | undefined) {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** Straight-line distance in metres between two points. */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

export function requireOrder(db: DatabaseSync, orderId: number): Order {
  const o = getOrder(db, orderId);
  if (!o) throw new AuctionError("Order not found.");
  return o;
}

/**
 * The winner saves (or corrects, until they pay) their shipping address. This prices delivery
 * from the item's size and the distance from the pickup location. A return after failed
 * deliveries costs the same.
 */
export function setShippingAddress(db: DatabaseSync, orderId: number, userId: number, addr: ShippingAddress, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.buyer_id !== userId) throw new AuctionError("Only the winner can set the shipping address.");
  if (!["awaiting_address", "awaiting_payment"].includes(o.status))
    throw new AuctionError("You've already paid, so the address can't be changed here. Contact Bidwell if it's wrong.");
  for (const k of ["name", "phone", "line1", "city", "region", "country"] as const) {
    if (!addr[k]?.trim()) throw new AuctionError("Fill in every required address field.");
  }
  if (hasContactDetails(addr.name)) throw new AuctionError("Put only the recipient's name in the name box.");
  const pin = validPin(addr.lat, addr.lng);
  const a = getAuction(db, o.auction_id)!;
  const { feeCents } = quoteDelivery(db, a.size, { city: a.pickup_city, region: a.pickup_region }, { city: addr.city, region: addr.region });
  tx(db, () => {
    db.prepare(
      `UPDATE orders SET ship_name=?, ship_phone=?, ship_line1=?, ship_line2=?, ship_city=?, ship_region=?,
         ship_postal=?, ship_country=?, ship_lat=?, ship_lng=?, delivery_fee_cents=?, return_fee_cents=?, total_cents=amount_cents + ?, updated_at=? WHERE id = ?`
    ).run(
      addr.name.trim(),
      addr.phone.trim(),
      addr.line1.trim(),
      addr.line2?.trim() || null,
      addr.city.trim(),
      addr.region.trim(),
      addr.postal?.trim() || null,
      addr.country.trim(),
      pin?.lat ?? null,
      pin?.lng ?? null,
      feeCents,
      feeCents,
      feeCents,
      now,
      orderId
    );
    // Any checkout started for the old total is now void, so it can't be used to pay the old amount.
    db.prepare(`UPDATE payments SET status = 'failed', updated_at = ? WHERE order_id = ? AND status = 'pending'`).run(now, orderId);
    if (o.status === "awaiting_address") {
      setStatus(db, orderId, "awaiting_payment", `Shipping address added. Delivery costs ${formatMoney(feeCents)}. Waiting for payment.`, now);
    } else {
      db.prepare(`INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)`).run(
        orderId,
        o.status,
        `Shipping address updated. Delivery costs ${formatMoney(feeCents)}.`,
        now
      );
    }
  });
}

/**
 * A Bidwell admin confirms that the winner paid into Bidwell's own account outside the site
 * (bank transfer, cash). The money is then held in escrow exactly like an online payment.
 * The caller must check the user is an admin.
 */
export function markPaidOffline(db: DatabaseSync, orderId: number, note: string, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.status !== "awaiting_payment") throw new AuctionError("This order isn't waiting for payment.");
  tx(db, () => {
    markOrderPaid(db, o, now);
    setStatus(db, orderId, "paid", `Bidwell confirmed payment of ${formatMoney(o.total_cents)} received${note.trim() ? ` (${note.trim()})` : ""}. Held in escrow.`, now);
  });
}

export type DeliveryPartner = { id: number; name: string; company: string | null; email: string; insured: number };

export function listDeliveryPartners(db: DatabaseSync): DeliveryPartner[] {
  return db
    .prepare(`SELECT id, name, company, email, insured FROM users WHERE role = 'courier' ORDER BY COALESCE(company, name)`)
    .all() as DeliveryPartner[];
}

/** Items that sold for more than INSURED_COURIER_ABOVE need a registered, insured courier company. */
export function needsInsuredCourier(o: Pick<Order, "amount_cents">): boolean {
  return o.amount_cents > Math.round(insuredCourierAbove() * 100);
}

function pickPartner(db: DatabaseSync, o: Order, courierId: number, missing: string) {
  const partner = db.prepare(`SELECT id, name, company, insured FROM users WHERE id = ? AND role = 'courier'`).get(courierId) as
    | { id: number; name: string; company: string | null; insured: number }
    | undefined;
  if (!partner) throw new AuctionError(missing);
  if (partner.id === o.buyer_id || partner.id === o.seller_id)
    throw new AuctionError("A delivery partner can't deliver an order they are buying or selling.");
  if (needsInsuredCourier(o) && !partner.insured)
    throw new AuctionError(`This item sold for more than ${formatMoney(Math.round(insuredCourierAbove() * 100))}, so it must go with a registered, insured courier company.`);
  return partner;
}

/**
 * An admin turns an existing account into a delivery partner account. `insured` marks a
 * registered courier company with insurance, which expensive items need.
 */
export function addDeliveryPartner(db: DatabaseSync, email: string, company: string, insured = false) {
  if (!company.trim()) throw new AuctionError("Enter the delivery company's name.");
  const r = db
    .prepare(`UPDATE users SET role = 'courier', company = ?, insured = ? WHERE email = ?`)
    .run(company.trim(), insured ? 1 : 0, email.trim().toLowerCase());
  if (!r.changes) throw new AuctionError("No account uses that email. Ask the rider to sign up first.");
}

export function removeDeliveryPartner(db: DatabaseSync, userId: number) {
  const busy = db.prepare(`SELECT 1 FROM orders WHERE courier_id = ? AND status = 'shipped' LIMIT 1`).get(userId);
  if (busy) throw new AuctionError("This partner still has deliveries in progress.");
  db.prepare(`UPDATE users SET role = 'member', company = NULL, insured = 0 WHERE id = ?`).run(userId);
}

/** Marks an order paid and starts the seller's clock to have the item ready. Call inside a transaction. */
export function markOrderPaid(db: DatabaseSync, o: Pick<Order, "id" | "seller_id" | "auction_title">, now: number) {
  const shipBy = now + dispatchDeadlineHours() * 3_600_000;
  db.prepare(`UPDATE orders SET escrow_status = 'held', ship_by = ? WHERE id = ?`).run(shipBy, o.id);
  notify(
    db,
    o.seller_id,
    `Bidwell: order #${o.id} ("${o.auction_title}") is paid. Mark it ready for collection within ${hoursText(dispatchDeadlineHours())} and a Bidwell partner will pick it up.`,
    now
  );
}

/**
 * The seller says the item is packed and ready. Bidwell then assigns a delivery partner. Sellers
 * don't pick their own rider, so a seller can't team up with one to fake a delivery.
 */
export function markReadyForCollection(db: DatabaseSync, orderId: number, userId: number, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.seller_id !== userId) throw new AuctionError("Only the seller can do this.");
  if (o.status !== "paid") throw new AuctionError("Wait for payment before getting the item ready.");
  if (o.ready_at) throw new AuctionError("You've already said it's ready. Bidwell is arranging collection.");
  tx(db, () => {
    db.prepare(`UPDATE orders SET ready_at = ? WHERE id = ?`).run(now, o.id);
    db.prepare(`INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)`).run(
      o.id,
      "paid",
      "The seller has the item ready for collection. Bidwell is assigning a delivery partner.",
      now
    );
  });
}

/**
 * A Bidwell admin gives the order to a delivery partner, who collects it from the seller. A
 * 6-digit delivery code is created; only the winner (and admins) can see it. The partner can't
 * be the buyer or the seller. The caller must check the user is an admin.
 */
export function assignCourier(db: DatabaseSync, orderId: number, courierId: number, tracking: string, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.status !== "paid") throw new AuctionError("Only paid orders can be given to a delivery partner.");
  const partner = pickPartner(db, o, courierId, "Choose a delivery partner.");
  const carrier = partner.company ?? partner.name;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  tx(db, () => {
    db.prepare(
      `UPDATE orders SET carrier = ?, courier_id = ?, tracking_number = ?, delivery_code = ?, delivery_code_attempts = 0, shipped_at = ?, ready_at = COALESCE(ready_at, ?) WHERE id = ?`
    ).run(carrier, partner.id, tracking.trim() || null, code, now, now, orderId);
    setStatus(db, orderId, "shipped", `Bidwell assigned ${carrier} to collect and deliver it${tracking.trim() ? ` (tracking ${tracking.trim()})` : ""}.`, now);
    notify(
      db,
      o.buyer_id,
      `Bidwell: "${o.auction_title}" is on its way with ${carrier}. Your delivery code is ${code}. Give it ONLY when the item is in your hands. Never accept or confirm anything for the rider before checking the item.`,
      now
    );
    notify(db, o.seller_id, `Bidwell: ${carrier} will collect order #${o.id}. Only hand it to them, and let them photograph it before they leave.`, now);
  });
}

export type DeliveryProof =
  | { method: "code"; code: string; recipientName: string; photoPath?: string | null }
  | { method: "signature"; signature: string; recipientName: string; photoPath?: string | null };

/**
 * The partner collects the item from the seller and photographs it. If it arrives damaged, the
 * pickup photo and the handover photo show whether it happened on the way.
 */
export function confirmPickup(db: DatabaseSync, orderId: number, courierId: number, photoPath: string | null, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.courier_id !== courierId) throw new AuctionError("This delivery isn't assigned to you.");
  if (o.status !== "shipped") throw new AuctionError("This order isn't waiting for collection.");
  if (o.picked_up_at) throw new AuctionError("You've already collected this item.");
  if (!photoPath) throw new AuctionError("Take a photo of the item when you collect it.");
  tx(db, () => {
    db.prepare(`UPDATE orders SET pickup_photo = ?, picked_up_at = ? WHERE id = ?`).run(photoPath, now, o.id);
    setStatus(db, o.id, "shipped", `${o.carrier} collected the item from the seller and photographed it.`, now);
  });
}

/**
 * The delivery partner confirms they handed the item over. With the winner's code, the check
 * period starts at once. A signature also needs a photo of the handover and waits for a Bidwell
 * admin to check it before the check period starts, because anyone can draw a squiggle.
 */
export function confirmDeliveryByPartner(db: DatabaseSync, orderId: number, courierId: number, proof: DeliveryProof, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.courier_id !== courierId) throw new AuctionError("This delivery isn't assigned to you.");
  if (o.status !== "shipped") throw new AuctionError("This order isn't out for delivery.");
  if (!o.picked_up_at) throw new AuctionError("Confirm you collected the item (with a photo) before delivering it.");
  if (!proof.recipientName.trim()) throw new AuctionError("Enter the name of the person who received it.");
  if (!proof.photoPath) throw new AuctionError("Take a photo of the item being handed over.");
  if (proof.method === "code") {
    if (o.delivery_code_attempts >= MAX_CODE_ATTEMPTS)
      throw new AuctionError("Too many wrong codes. Take the recipient's signature and a photo instead.");
    const given = proof.code.replace(/\D/g, "");
    const ok = given.length === 6 && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(o.delivery_code ?? "------"));
    if (!ok) {
      db.prepare(`UPDATE orders SET delivery_code_attempts = delivery_code_attempts + 1 WHERE id = ?`).run(o.id);
      const left = MAX_CODE_ATTEMPTS - o.delivery_code_attempts - 1;
      throw new AuctionError(
        left > 0 ? `That code doesn't match. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Take the recipient's signature and a photo instead."
      );
    }
  } else {
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]{200,}$/.test(proof.signature) || proof.signature.length > 400_000)
      throw new AuctionError("Ask the recipient to sign in the box.");
  }
  tx(db, () => {
    db.prepare(`UPDATE orders SET delivery_method = ?, delivery_recipient = ?, delivery_signature = ?, delivery_photo = ? WHERE id = ?`).run(
      proof.method,
      proof.recipientName.trim(),
      proof.method === "signature" ? proof.signature : null,
      proof.photoPath ?? null,
      o.id
    );
    if (proof.method === "code") {
      confirmDelivery(db, o, now, `${o.carrier} delivered it to ${proof.recipientName.trim()}, confirmed by the winner's delivery code.`);
    } else {
      db.prepare(`UPDATE orders SET delivered_at = ?, release_at = NULL, delivery_review = 'pending' WHERE id = ?`).run(now, o.id);
      setStatus(
        db,
        o.id,
        "delivered",
        `${o.carrier} says it was delivered to ${proof.recipientName.trim()}, by signature and photo. Bidwell is checking this before the seller can be paid.`,
        now
      );
      notify(
        db,
        o.buyer_id,
        `Bidwell: ${o.carrier} marked order #${o.id} delivered by SIGNATURE. If you did not receive "${o.auction_title}", report a problem on your order page now.`,
        now
      );
    }
  });
}

/**
 * An admin checks a signature delivery. Approving starts the check period; rejecting puts the
 * order back out for delivery. The caller must check the user is an admin.
 */
export function reviewSignatureDelivery(db: DatabaseSync, orderId: number, approve: boolean, note: string, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.status !== "delivered" || o.delivery_review !== "pending") throw new AuctionError("This delivery isn't waiting for a check.");
  if (!approve && note.trim().length < 5) throw new AuctionError("Say why the delivery wasn't accepted.");
  tx(db, () => {
    if (approve) {
      db.prepare(`UPDATE orders SET delivery_review = 'approved' WHERE id = ?`).run(o.id);
      confirmDelivery(db, o, now, `Bidwell checked the signature and photo${note.trim() ? ` (${note.trim()})` : ""}.`);
    } else {
      db.prepare(
        `UPDATE orders SET delivery_review = NULL, delivery_method = NULL, delivery_recipient = NULL, delivery_signature = NULL, delivery_photo = NULL, delivered_at = NULL WHERE id = ?`
      ).run(o.id);
      setStatus(db, o.id, "shipped", `Bidwell didn't accept the signature delivery: ${note.trim()}. The item is still out for delivery.`, now);
      notify(db, o.buyer_id, `Bidwell: we didn't accept the rider's delivery proof for order #${o.id}. It's still out for delivery.`, now);
    }
  });
}

/** Admin override when a partner can't confirm in the app (e.g. phone died). The caller checks admin rights. */
export function adminConfirmDelivery(db: DatabaseSync, orderId: number, note: string, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.status !== "shipped") throw new AuctionError("This order isn't out for delivery.");
  if (!note.trim()) throw new AuctionError("Say how the delivery was confirmed.");
  tx(db, () => {
    db.prepare(`UPDATE orders SET delivery_method = 'admin', delivery_recipient = ? WHERE id = ?`).run(note.trim(), o.id);
    confirmDelivery(db, o, now, `Bidwell confirmed delivery: ${note.trim()}.`);
  });
}

export type DeliveryAttempt = {
  id: number;
  order_id: number;
  courier_id: number;
  attempt_no: number;
  note: string;
  photo_path: string;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  voided: number;
  created_at: number;
};

export function deliveryAttempts(db: DatabaseSync, orderId: number): DeliveryAttempt[] {
  return db.prepare(`SELECT * FROM delivery_attempts WHERE order_id = ? ORDER BY attempt_no`).all(orderId) as DeliveryAttempt[];
}

/** Failed attempts that count (Bidwell can throw out ones it doesn't believe). */
export function validAttempts(db: DatabaseSync, orderId: number): DeliveryAttempt[] {
  return deliveryAttempts(db, orderId).filter((t) => !t.voided);
}

/** True when the partner has recorded every allowed failed attempt and Bidwell hasn't decided yet. */
export function awaitingReturnReview(db: DatabaseSync, o: Pick<Order, "id" | "status">): boolean {
  return o.status === "shipped" && validAttempts(db, o.id).length >= MAX_DELIVERY_ATTEMPTS;
}

/**
 * The delivery partner records a failed attempt, proven by a photo at the address and the phone's
 * location. Attempts must be hours apart, the location must be accurate, and if the winner dropped
 * a map pin it must be near it. The winner is texted after each one. After the last allowed
 * attempt a Bidwell admin reviews them before the item goes back.
 */
export function recordFailedAttempt(
  db: DatabaseSync,
  orderId: number,
  courierId: number,
  input: { note: string; photoPath: string; lat?: number | null; lng?: number | null; accuracyM?: number | null },
  now = Date.now()
): number {
  const o = requireOrder(db, orderId);
  if (o.courier_id !== courierId) throw new AuctionError("This delivery isn't assigned to you.");
  if (o.status !== "shipped") throw new AuctionError("This order isn't out for delivery.");
  if (!o.picked_up_at) throw new AuctionError("Confirm you collected the item (with a photo) first.");
  if (!input.photoPath) throw new AuctionError("Take a photo at the address as proof of the visit.");
  if (input.note.trim().length < 5) throw new AuctionError("Say what happened, e.g. nobody home, phone off.");
  const valid = validAttempts(db, orderId);
  if (valid.length >= MAX_DELIVERY_ATTEMPTS) throw new AuctionError("All attempts are recorded. Bidwell is reviewing them.");
  const last = valid[valid.length - 1];
  const gapMs = MIN_HOURS_BETWEEN_ATTEMPTS * 3_600_000;
  if (last && now - last.created_at < gapMs)
    throw new AuctionError(`Attempts must be at least ${hoursText(MIN_HOURS_BETWEEN_ATTEMPTS)} apart. Try again after ${new Date(last.created_at + gapMs).toUTCString().slice(17, 22)} GMT.`);
  const gps = input.lat != null && input.lng != null && Number.isFinite(input.lat) && Number.isFinite(input.lng);
  if (!gps) throw new AuctionError("Turn on location and allow it for this site. A failed attempt needs your location.");
  if (input.accuracyM == null || !(input.accuracyM <= MAX_GPS_ACCURACY_M))
    throw new AuctionError(`Your location isn't accurate enough (needs to be within ${MAX_GPS_ACCURACY_M} m). Step outside and try again.`);
  if (o.ship_lat != null && o.ship_lng != null) {
    const away = distanceM(input.lat!, input.lng!, o.ship_lat, o.ship_lng);
    if (away > MAX_DISTANCE_FROM_PIN_M)
      throw new AuctionError(`You're about ${Math.round(away)} m from the winner's map pin. Go to the address before recording an attempt.`);
  }
  const n = deliveryAttempts(db, orderId).length + 1;
  const count = valid.length + 1;
  tx(db, () => {
    db.prepare(
      `INSERT INTO delivery_attempts (order_id, courier_id, attempt_no, note, photo_path, lat, lng, accuracy_m, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(o.id, courierId, n, input.note.trim().slice(0, 1000), input.photoPath, input.lat!, input.lng!, input.accuracyM ?? null, now);
    if (count < MAX_DELIVERY_ATTEMPTS) {
      setStatus(db, o.id, "shipped", `Delivery attempt ${count} of ${MAX_DELIVERY_ATTEMPTS} failed: ${input.note.trim()} (photo and location recorded).`, now);
      notify(
        db,
        o.buyer_id,
        `Bidwell: ${o.carrier} couldn't deliver order #${o.id} (attempt ${count} of ${MAX_DELIVERY_ATTEMPTS}): ${input.note.trim()}. The next try is in ${hoursText(MIN_HOURS_BETWEEN_ATTEMPTS)} or later. If the rider never came, report a problem on your order page.`,
        now
      );
    } else {
      setStatus(
        db,
        o.id,
        "shipped",
        `Delivery attempt ${count} of ${MAX_DELIVERY_ATTEMPTS} failed: ${input.note.trim()} (photo and location recorded). Bidwell is reviewing the attempts before the item goes back to the seller.`,
        now
      );
      notify(
        db,
        o.buyer_id,
        `Bidwell: delivery of order #${o.id} failed ${MAX_DELIVERY_ATTEMPTS} times. Bidwell is checking the attempts before returning it to the seller. If the rider never came, report a problem now.`,
        now
      );
    }
  });
  return count;
}

/**
 * An admin reviews the failed attempts. Approving sends the item back to the seller at the
 * winner's cost; rejecting throws out the latest attempt so the partner must try again.
 * The caller must check the user is an admin.
 */
export function reviewFailedAttempts(db: DatabaseSync, orderId: number, approve: boolean, note: string, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (!awaitingReturnReview(db, o)) throw new AuctionError("This order isn't waiting for a failed-delivery review.");
  if (!approve && note.trim().length < 5) throw new AuctionError("Say why the attempt doesn't count.");
  tx(db, () => {
    if (approve) {
      earnAttempts(db, o.id, now);
      startReturn(db, o, "failed_delivery", now, `Bidwell checked the ${MAX_DELIVERY_ATTEMPTS} failed attempts. The item is going back to the seller at the winner's cost.`);
    } else {
      const last = validAttempts(db, o.id).at(-1)!;
      db.prepare(`UPDATE delivery_attempts SET voided = 1 WHERE id = ?`).run(last.id);
      setStatus(db, o.id, "shipped", `Bidwell didn't accept attempt ${last.attempt_no}: ${note.trim()}. The partner must try again.`, now);
    }
  });
}

/**
 * Sends an order back to the seller: after failed deliveries, or after a reported problem where
 * the winner is refunded once the item is back. The seller gets a return code for the partner.
 * Call inside a transaction.
 */
export function startReturn(db: DatabaseSync, o: Order, kind: "failed_delivery" | "dispute", now: number, why: string, courierId?: number) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  if (courierId != null) {
    const partner = pickPartner(db, o, courierId, "Choose a delivery partner to collect the item.");
    db.prepare(`UPDATE orders SET courier_id = ?, carrier = ? WHERE id = ?`).run(partner.id, partner.company ?? partner.name, o.id);
  }
  db.prepare(`UPDATE orders SET return_code = ?, return_kind = ?, delivery_code_attempts = 0 WHERE id = ?`).run(code, kind, o.id);
  setStatus(db, o.id, "returning", why, now);
  notify(db, o.seller_id, `Bidwell: order #${o.id} is coming back to you. Give the rider your return code (on the order page) only once the item is in your hands.`, now);
}

/**
 * The partner hands the item back to the seller, proven by the seller's return code or
 * signature. The caller (escrow) then refunds the winner: what's left after fees for a failed
 * delivery, or everything after an upheld problem report.
 */
export function confirmReturnToSeller(db: DatabaseSync, orderId: number, courierId: number, proof: DeliveryProof, now = Date.now()) {
  const o = requireOrder(db, orderId);
  if (o.courier_id !== courierId) throw new AuctionError("This return isn't assigned to you.");
  if (o.status !== "returning") throw new AuctionError("This order isn't being returned.");
  if (!proof.recipientName.trim()) throw new AuctionError("Enter the name of the person who took it back.");
  if (proof.method === "code") {
    if (o.delivery_code_attempts >= MAX_CODE_ATTEMPTS) throw new AuctionError("Too many wrong codes. Take the seller's signature instead.");
    const given = proof.code.replace(/\D/g, "");
    if (!(given.length === 6 && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(o.return_code ?? "------")))) {
      db.prepare(`UPDATE orders SET delivery_code_attempts = delivery_code_attempts + 1 WHERE id = ?`).run(o.id);
      throw new AuctionError("That return code doesn't match.");
    }
  } else if (!/^data:image\/png;base64,[A-Za-z0-9+/=]{200,}$/.test(proof.signature) || proof.signature.length > 400_000) {
    throw new AuctionError("Ask the seller to sign in the box.");
  }
  tx(db, () => {
    db.prepare(`UPDATE orders SET returned_at = ? WHERE id = ?`).run(now, o.id);
    earnReturn(db, o, now);
    setStatus(db, o.id, "returned", `${o.carrier} returned the item to ${proof.recipientName.trim()} (${proof.method === "code" ? "seller's return code" : "signature"}).`, now);
  });
}

export function deliveriesForPartner(db: DatabaseSync, courierId: number): Order[] {
  return db
    .prepare(`${ORDER_SELECT} WHERE o.courier_id = ? ORDER BY o.status IN ('shipped','returning') DESC, o.shipped_at DESC LIMIT 200`)
    .all(courierId) as Order[];
}

/**
 * Starts the check period once delivery is confirmed. It counts daytime hours only and is longer
 * for electronics (see rules.ts). The winner is texted now and an hour before the money is released.
 */
export function confirmDelivery(db: DatabaseSync, o: Order, now: number, why: string) {
  const releaseAt = releaseTimeFor(now, o.auction_category);
  db.prepare(`UPDATE orders SET delivered_at = COALESCE(delivered_at, ?), release_at = ? WHERE id = ?`).run(now, releaseAt, o.id);
  earnDelivery(db, o, now);
  const when = new Date(releaseAt).toUTCString().slice(0, 22) + " GMT";
  setStatus(db, o.id, "delivered", `${why} Funds release to the seller at ${when} unless a problem is reported.`, now);
  notify(
    db,
    o.buyer_id,
    `Bidwell: order #${o.id} was delivered. Check "${o.auction_title}" now. The seller is paid at ${when} unless you report a problem. Never accept just because the rider asks.`,
    now
  );
  notify(db, o.buyer_id, `Bidwell reminder: the seller is paid in 1 hour for order #${o.id}. Report any problem on your order page now.`, now, releaseAt - 3_600_000);
}

/** Cancels the 1-hour reminder once the order no longer needs it. */
export function cancelReleaseReminder(db: DatabaseSync, o: Pick<Order, "buyer_id">, now = Date.now()) {
  cancelScheduled(db, o.buyer_id, "Bidwell reminder: the seller is paid in 1 hour", now);
}

/* -------------------------------- Payments -------------------------------- */

export type Payment = {
  id: number;
  order_id: number;
  provider: string;
  reference: string;
  amount_cents: number;
  currency: string;
  status: "pending" | "success" | "failed";
  provider_ref: string | null;
  mismatch: number;
  created_at: number;
  updated_at: number;
};

/** Opens a pending payment for the winner. The caller then hands its reference to the provider. */
export function createPayment(
  db: DatabaseSync,
  orderId: number,
  userId: number,
  provider: string,
  currency: string,
  now = Date.now()
): Payment & { buyer_email: string } {
  const o = requireOrder(db, orderId);
  if (o.buyer_id !== userId) throw new AuctionError("Only the winner can pay for this order.");
  if (o.status === "awaiting_address") throw new AuctionError("Add your shipping address before paying.");
  if (o.status !== "awaiting_payment") throw new AuctionError("This order has already been paid.");
  const reference = `ord${o.id}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(
    `INSERT INTO payments (order_id, provider, reference, amount_cents, currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(o.id, provider, reference, o.total_cents, currency, now, now);
  return { ...getPayment(db, reference)!, buyer_email: o.buyer_email };
}

export function getPayment(db: DatabaseSync, reference: string): Payment | undefined {
  return db.prepare(`SELECT * FROM payments WHERE reference = ?`).get(reference) as Payment | undefined;
}

/**
 * Records what the provider said about a payment. On a verified success for the full amount the
 * order moves to "paid". Safe to call more than once for the same reference (callback + webhook).
 */
export function applyPaymentResult(
  db: DatabaseSync,
  reference: string,
  result: { status: "success" | "failed" | "pending"; amountCents: number; currency: string; providerRef?: string },
  providerLabel: string,
  now = Date.now()
): { orderId: number; outcome: "paid" | "already_paid" | "failed" | "pending" | "mismatch" } {
  return tx(db, () => {
    const p = getPayment(db, reference);
    if (!p) throw new AuctionError("Unknown payment reference.");
    if (p.status === "success") return { orderId: p.order_id, outcome: "already_paid" as const };
    if (p.mismatch) return { orderId: p.order_id, outcome: "mismatch" as const };
    if (result.status === "pending") return { orderId: p.order_id, outcome: "pending" as const };
    if (result.status === "failed") {
      db.prepare(`UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ?`).run(now, p.id);
      return { orderId: p.order_id, outcome: "failed" as const };
    }
    const order = getOrder(db, p.order_id)!;
    // Money arrived, but for a checkout that was cancelled (the address changed), for the wrong
    // amount, or after the order moved on. Don't count it; flag it so Bidwell gives it back.
    const stale = p.status === "failed" || order.status !== "awaiting_payment";
    const wrongAmount =
      result.amountCents !== p.amount_cents || result.amountCents !== order.total_cents || result.currency.toUpperCase() !== p.currency.toUpperCase();
    if (stale || wrongAmount) {
      db.prepare(`UPDATE payments SET status = 'failed', mismatch = 1, provider_ref = ?, updated_at = ? WHERE id = ?`).run(
        result.providerRef ?? null,
        now,
        p.id
      );
      db.prepare(`INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)`).run(
        p.order_id,
        order.status,
        `A payment of ${formatMoney(result.amountCents)} (ref ${p.reference}) didn't match this order${stale ? " because that checkout had been cancelled" : ""}. Bidwell will give it back.`,
        now
      );
      return { orderId: p.order_id, outcome: "mismatch" as const };
    }
    db.prepare(`UPDATE payments SET status = 'success', provider_ref = ?, updated_at = ? WHERE id = ?`).run(
      result.providerRef ?? null,
      now,
      p.id
    );
    const o = order;
    if (o.status === "awaiting_payment") {
      markOrderPaid(db, o, now);
      setStatus(
        db,
        o.id,
        "paid",
        `Paid ${formatMoney(p.amount_cents)} via ${providerLabel} (ref ${p.reference}). Bidwell is holding it in escrow.`,
        now
      );
    }
    return { orderId: p.order_id, outcome: "paid" as const };
  });
}
