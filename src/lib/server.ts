import "server-only";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getDb } from "./db.ts";
import { closeDueAuctions } from "./auctions.ts";
import { adminPhonesMissing, isAdminUser, processPayouts, processRefunds, runEscrowTimers } from "./escrow.ts";
import { assertLiveConfig } from "./config.ts";
import { sendNotifications } from "./notify.ts";
import { smsProvider } from "./sms.ts";
import { getProvider, payoutProvider } from "./payments/index.ts";
import { userForSession, type User } from "./users.ts";

export const SESSION_COOKIE = "sid";

export type SessionUser = User & {
  /** Can use admin pages right now. */
  isAdmin: boolean;
  /** Is an admin but this session hasn't passed the text-message check yet. */
  adminNeedsCode: boolean;
};

/** The database, with time-based steps (closing auctions, escrow releases) brought up to date. */
export function db() {
  assertLiveConfig();
  const d = getDb();
  closeDueAuctions(d);
  runEscrowTimers(d);
  return d;
}

/** Sends queued payouts and refunds to the provider. Never throws: failures are recorded on the rows. */
export async function moveMoney() {
  const d = getDb();
  try {
    await processRefunds(d, getProvider);
    await processPayouts(d, payoutProvider());
  } catch (e) {
    console.error("moving money failed", e);
  }
  try {
    let sms = null;
    try {
      sms = smsProvider();
    } catch {
      sms = null; // No SMS provider set: messages still show on members' account pages.
    }
    await sendNotifications(d, sms);
  } catch (e) {
    console.error("sending texts failed", e);
  }
}

export async function currentUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const u = userForSession(getDb(), token);
  if (!u) return null;
  const eligible = isAdminUser(u);
  // With ADMIN_PHONES set, admins also confirm a texted code once per session.
  const ok = eligible && (adminPhonesMissing() || u.admin_ok_at != null);
  return { ...u, isAdmin: ok, adminNeedsCode: eligible && !ok };
}

export async function requireUser(next = "/"): Promise<SessionUser> {
  const u = await currentUser();
  if (!u) redirect(`/login?next=${encodeURIComponent(next)}`);
  return u;
}

export async function requireAdmin(): Promise<SessionUser> {
  const u = await requireUser("/admin");
  if (u.adminNeedsCode) redirect("/admin/confirm");
  if (!u.isAdmin) notFound();
  return u;
}

/** The visitor's network address, for rate limits. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim();
}

export type FormState = { error?: string; ok?: string; confirmBig?: boolean; step?: string } | undefined;
