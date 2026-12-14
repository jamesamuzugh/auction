import type { DatabaseSync } from "./db.ts";
import crypto from "node:crypto";
import { AuctionError } from "./auctions.ts";

export type User = {
  id: number;
  email: string;
  name: string;
  role?: "member" | "courier";
  company?: string | null;
  phone?: string | null;
  phone_verified_at?: number | null;
  email_verified_at?: number | null;
  strikes?: number;
  /** When this session passed the admin text-message check, if it has. */
  admin_ok_at?: number | null;
};

const SESSION_DAYS = 30;

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, "hex"));
}

export function registerUser(db: DatabaseSync, email: string, name: string, password: string): User {
  email = email.trim().toLowerCase();
  name = name.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuctionError("Enter a valid email address.");
  if (!name) throw new AuctionError("Enter your name.");
  if (/\d{4,}|@|https?:|www\./i.test(name)) throw new AuctionError("Use just your name, without numbers or links.");
  name = name.slice(0, 80);
  if (password.length < 8) throw new AuctionError("Password must be at least 8 characters.");
  const exists = db.prepare(`SELECT 1 FROM users WHERE email = ?`).get(email);
  if (exists) throw new AuctionError("An account with that email already exists.");
  const r = db
    .prepare(`INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)`)
    .run(email, name, hashPassword(password), Date.now());
  return { id: Number(r.lastInsertRowid), email, name };
}

export function authenticate(db: DatabaseSync, email: string, password: string): User {
  const row = db
    .prepare(`SELECT id, email, name, password_hash FROM users WHERE email = ?`)
    .get(email.trim().toLowerCase()) as (User & { password_hash: string }) | undefined;
  if (!row || !verifyPassword(password, row.password_hash)) throw new AuctionError("Wrong email or password.");
  return { id: row.id, email: row.email, name: row.name };
}

export function createSession(db: DatabaseSync, userId: number): { token: string; expires: Date } {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  db.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`).run(token, userId, expires.getTime());
  return { token, expires };
}

export function userForSession(db: DatabaseSync, token: string | undefined): User | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.company, u.phone, u.phone_verified_at, u.email_verified_at, u.strikes, s.admin_ok_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`
    )
    .get(token, Date.now()) as User | undefined;
  return row ?? null;
}

export function deleteSession(db: DatabaseSync, token: string) {
  db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
}

/* ------------------------- Sign-in limits and password resets ------------------------- */

/** Ends every session for a member (after a password reset). */
export function deleteAllSessions(db: DatabaseSync, userId: number) {
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
}

export function setPassword(db: DatabaseSync, userId: number, password: string) {
  if (password.length < 8) throw new AuctionError("Password must be at least 8 characters.");
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashPassword(password), userId);
}

/** Marks this session as having passed the admin text-message check. */
export function markAdminSession(db: DatabaseSync, token: string, now = Date.now()) {
  db.prepare(`UPDATE sessions SET admin_ok_at = ? WHERE token = ?`).run(now, token);
}

/**
 * Counts failures per key (an email or a network address) in a rolling window, and locks the key
 * once there are too many. Returns a message while locked.
 */
export function checkLock(db: DatabaseSync, key: string, now = Date.now()): string | null {
  const r = db.prepare(`SELECT locked_until FROM login_failures WHERE key = ?`).get(key) as { locked_until: number | null } | undefined;
  if (r?.locked_until && r.locked_until > now) {
    const mins = Math.ceil((r.locked_until - now) / 60_000);
    return `Too many tries. Wait ${mins} minute${mins === 1 ? "" : "s"} and try again, or reset your password.`;
  }
  return null;
}

export function recordFailure(db: DatabaseSync, key: string, max: number, lockMs: number, now = Date.now()) {
  const r = db.prepare(`SELECT count, first_at FROM login_failures WHERE key = ?`).get(key) as { count: number; first_at: number } | undefined;
  const fresh = !r || now - r.first_at > lockMs;
  const count = fresh ? 1 : r.count + 1;
  db.prepare(
    `INSERT INTO login_failures (key, count, first_at, locked_until) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET count = excluded.count, first_at = excluded.first_at, locked_until = excluded.locked_until`
  ).run(key, count, fresh ? now : r.first_at, count >= max ? now + lockMs : null);
}

export function clearFailures(db: DatabaseSync, key: string) {
  db.prepare(`DELETE FROM login_failures WHERE key = ?`).run(key);
}

/** Looks a member up by email, for password resets. */
export function userByEmail(db: DatabaseSync, email: string) {
  return db
    .prepare(`SELECT id, email, name, phone, phone_verified_at FROM users WHERE email = ?`)
    .get(email.trim().toLowerCase()) as (User & { phone: string | null; phone_verified_at: number | null }) | undefined;
}
