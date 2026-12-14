/**
 * Six-digit codes texted to a member's verified phone, for password resets, the admin second
 * step and changing payout details. Codes are stored hashed, expire, allow a few tries, and
 * can't be re-sent too often.
 */
import type { DatabaseSync } from "./db.ts";
import crypto from "node:crypto";
import { AuctionError } from "./auctions.ts";

export type CodePurpose = "reset" | "admin" | "payout";

export const CODE_TTL_MS = 10 * 60_000;
const RESEND_MS = 60_000;
const MAX_TRIES = 5;

const hash = (code: string) => crypto.createHash("sha256").update(code).digest("hex");

/** Creates (or replaces) the code for this purpose and owner, and returns it for texting. */
export function issueCode(db: DatabaseSync, purpose: CodePurpose, owner: string, data: unknown = null, now = Date.now()): string {
  const prev = db.prepare(`SELECT sent_at FROM one_time_codes WHERE purpose = ? AND owner = ?`).get(purpose, owner) as
    | { sent_at: number }
    | undefined;
  if (prev && now - prev.sent_at < RESEND_MS) {
    throw new AuctionError(`Wait ${Math.ceil((RESEND_MS - (now - prev.sent_at)) / 1000)} seconds before asking for another code.`);
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare(
    `INSERT INTO one_time_codes (purpose, owner, code_hash, data, attempts, expires_at, sent_at) VALUES (?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (purpose, owner) DO UPDATE SET code_hash = excluded.code_hash, data = excluded.data, attempts = 0,
       expires_at = excluded.expires_at, sent_at = excluded.sent_at`
  ).run(purpose, owner, hash(code), data == null ? null : JSON.stringify(data), now + CODE_TTL_MS, now);
  return code;
}

/** Checks a code. On success it's used up and the data stored with it is returned. */
export function useCode<T = unknown>(db: DatabaseSync, purpose: CodePurpose, owner: string, input: string, now = Date.now()): T | null {
  const row = db.prepare(`SELECT * FROM one_time_codes WHERE purpose = ? AND owner = ?`).get(purpose, owner) as
    | { code_hash: string; data: string | null; attempts: number; expires_at: number }
    | undefined;
  if (!row) throw new AuctionError("Ask for a code first.");
  if (row.expires_at < now) throw new AuctionError("That code has expired. Ask for a new one.");
  if (row.attempts >= MAX_TRIES) throw new AuctionError("Too many wrong codes. Ask for a new one.");
  const given = input.replace(/\D/g, "");
  const ok = given.length === 6 && crypto.timingSafeEqual(Buffer.from(hash(given)), Buffer.from(row.code_hash));
  if (!ok) {
    db.prepare(`UPDATE one_time_codes SET attempts = attempts + 1 WHERE purpose = ? AND owner = ?`).run(purpose, owner);
    throw new AuctionError("That code isn't right.");
  }
  db.prepare(`DELETE FROM one_time_codes WHERE purpose = ? AND owner = ?`).run(purpose, owner);
  return (row.data ? JSON.parse(row.data) : null) as T | null;
}

/** Whether a code is waiting for this purpose and owner (to show the second step of a form). */
export function hasCode(db: DatabaseSync, purpose: CodePurpose, owner: string, now = Date.now()): boolean {
  return !!db.prepare(`SELECT 1 FROM one_time_codes WHERE purpose = ? AND owner = ? AND expires_at > ?`).get(purpose, owner, now);
}
