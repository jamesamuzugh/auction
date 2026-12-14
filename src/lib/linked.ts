/**
 * Spotting one person (or one household) behind several accounts, to stop sellers bidding up
 * their own items (shill bidding). Accounts are "linked" when they share a browser, a payout
 * account number or a delivery address.
 */
import type { DatabaseSync } from "./db.ts";

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Records the browser a member is using. Called on sign-in, sign-up and bids. */
export function recordDevice(db: DatabaseSync, userId: number, deviceId: string, ip: string | null, now = Date.now()) {
  if (!deviceId) return;
  db.prepare(
    `INSERT INTO user_devices (user_id, device_id, ip, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen = excluded.last_seen, ip = excluded.ip`
  ).run(userId, deviceId, ip, now, now);
}

function addresses(db: DatabaseSync, userId: number): Set<string> {
  const rows = db
    .prepare(`SELECT ship_line1, ship_city FROM orders WHERE buyer_id = ? AND ship_line1 IS NOT NULL`)
    .all(userId) as { ship_line1: string; ship_city: string }[];
  return new Set(rows.map((r) => `${norm(r.ship_line1)}|${norm(r.ship_city)}`).filter((k) => k.length > 4));
}

/** Why two accounts look like the same person or household, or null if they don't. */
export function linkReason(db: DatabaseSync, a: number, b: number): string | null {
  if (a === b) return "same account";
  const device = db
    .prepare(`SELECT 1 FROM user_devices x JOIN user_devices y ON x.device_id = y.device_id WHERE x.user_id = ? AND y.user_id = ? LIMIT 1`)
    .get(a, b);
  if (device) return "same device";
  const payout = db
    .prepare(`SELECT 1 FROM payout_accounts x JOIN payout_accounts y ON x.account_number = y.account_number WHERE x.user_id = ? AND y.user_id = ? LIMIT 1`)
    .get(a, b);
  if (payout) return "same payout account";
  const mine = addresses(db, a);
  for (const k of addresses(db, b)) if (mine.has(k)) return "same delivery address";
  return null;
}

/** Used when bidding: a short reason if the bidder is linked to the seller. */
export function linkedToSeller(db: DatabaseSync, bidderId: number, sellerId: number): string | null {
  return linkReason(db, bidderId, sellerId);
}

export type LinkedPair = { a_id: number; a_name: string; b_id: number; b_name: string; reason: string };

/** Every pair of linked accounts where one has bid on or bought from the other. For the admin page. */
export function linkedAccountReport(db: DatabaseSync, limit = 50): LinkedPair[] {
  const pairs = db
    .prepare(
      `SELECT DISTINCT b.user_id AS bidder, a.seller_id AS seller FROM bids b JOIN auctions a ON a.id = b.auction_id
       UNION SELECT buyer_id, seller_id FROM orders`
    )
    .all() as { bidder: number; seller: number }[];
  const names = new Map(
    (db.prepare(`SELECT id, name FROM users`).all() as { id: number; name: string }[]).map((u) => [u.id, u.name])
  );
  const out: LinkedPair[] = [];
  for (const p of pairs) {
    const reason = linkReason(db, p.bidder, p.seller);
    if (reason && p.bidder !== p.seller) out.push({ a_id: p.bidder, a_name: names.get(p.bidder) ?? "?", b_id: p.seller, b_name: names.get(p.seller) ?? "?", reason });
    if (out.length >= limit) break;
  }
  return out;
}

export type LoyalBidder = { bidder_id: number; bidder_name: string; seller_id: number; seller_name: string; auctions: number; share: number; wins: number };

/**
 * Bidders who bid almost only on one seller's items and rarely win: the usual pattern of a
 * friend pushing prices up. For the admin page; a flag to look at, not proof.
 */
export function loyalBidders(db: DatabaseSync, minAuctions = 3, minShare = 0.8): LoyalBidder[] {
  const rows = db
    .prepare(
      `SELECT b.user_id AS bidder_id, a.seller_id AS seller_id, COUNT(DISTINCT a.id) AS auctions,
         SUM(CASE WHEN a.winner_id = b.user_id THEN 1 ELSE 0 END) AS wins
       FROM (SELECT DISTINCT user_id, auction_id FROM bids) b JOIN auctions a ON a.id = b.auction_id
       GROUP BY b.user_id, a.seller_id`
    )
    .all() as { bidder_id: number; seller_id: number; auctions: number; wins: number }[];
  const totals = new Map<number, number>();
  for (const r of rows) totals.set(r.bidder_id, (totals.get(r.bidder_id) ?? 0) + r.auctions);
  const names = new Map(
    (db.prepare(`SELECT id, name FROM users`).all() as { id: number; name: string }[]).map((u) => [u.id, u.name])
  );
  return rows
    .filter((r) => r.auctions >= minAuctions && r.auctions / (totals.get(r.bidder_id) ?? 1) >= minShare && r.wins / r.auctions < 0.5)
    .map((r) => ({
      ...r,
      bidder_name: names.get(r.bidder_id) ?? "?",
      seller_name: names.get(r.seller_id) ?? "?",
      share: r.auctions / (totals.get(r.bidder_id) ?? 1),
    }));
}
