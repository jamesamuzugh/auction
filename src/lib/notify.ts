/**
 * Text messages to members about their orders. Code that changes an order calls notify() inside
 * its transaction, which only writes a row. sendNotifications() then sends whatever is due, so a
 * slow or failing SMS provider never blocks or undoes the order change.
 */
import type { DatabaseSync } from "./db.ts";
import type { SmsProvider } from "./sms.ts";

export type Notification = {
  id: number;
  user_id: number | null;
  phone: string | null;
  body: string;
  send_after: number;
  status: "pending" | "sent" | "failed" | "skipped";
  error: string | null;
  created_at: number;
  sent_at: number | null;
};

/** Queues a text to a member's verified phone. Members without one get it on their account page only. */
export function notify(db: DatabaseSync, userId: number, body: string, now = Date.now(), sendAfter = now) {
  const u = db.prepare(`SELECT phone, phone_verified_at FROM users WHERE id = ?`).get(userId) as
    | { phone: string | null; phone_verified_at: number | null }
    | undefined;
  const phone = u?.phone_verified_at ? u.phone : null;
  db.prepare(
    `INSERT INTO notifications (user_id, phone, body, send_after, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, phone, body.slice(0, 600), sendAfter, phone ? "pending" : "skipped", now);
}

/** Queues a text to a number that isn't a member's verified phone (e.g. an old mobile money number). */
export function notifyPhone(db: DatabaseSync, phone: string, body: string, now = Date.now()) {
  db.prepare(`INSERT INTO notifications (user_id, phone, body, send_after, status, created_at) VALUES (NULL, ?, ?, ?, 'pending', ?)`).run(
    phone,
    body.slice(0, 600),
    now,
    now
  );
}

/** Drops texts that were scheduled for later and no longer apply (e.g. a reminder before a release that already happened). */
export function cancelScheduled(db: DatabaseSync, userId: number, bodyStartsWith: string, now = Date.now()) {
  db.prepare(`UPDATE notifications SET status = 'skipped', error = 'no longer needed' WHERE user_id = ? AND status = 'pending' AND send_after > ? AND body LIKE ?`).run(
    userId,
    now,
    `${bodyStartsWith}%`
  );
}

/** Sends every text that is due. Each one is claimed first so two runs can't send it twice. */
export async function sendNotifications(db: DatabaseSync, sms: SmsProvider | null, now = Date.now()) {
  if (!sms) return { sent: 0 };
  const due = db.prepare(`SELECT * FROM notifications WHERE status = 'pending' AND send_after <= ? ORDER BY id LIMIT 50`).all(now) as Notification[];
  let sent = 0;
  for (const n of due) {
    const claim = db.prepare(`UPDATE notifications SET status = 'sent', sent_at = ? WHERE id = ? AND status = 'pending'`).run(now, n.id);
    if (!claim.changes || !n.phone) continue;
    try {
      const r = await sms.send(n.phone, n.body);
      if (r.ok) sent++;
      else db.prepare(`UPDATE notifications SET status = 'failed', error = ? WHERE id = ?`).run(r.error, n.id);
    } catch (e) {
      db.prepare(`UPDATE notifications SET status = 'failed', error = ? WHERE id = ?`).run((e as Error).message, n.id);
    }
  }
  return { sent };
}

/** The latest messages for a member, shown on their account page (useful when texts can't be sent). */
export function notificationsFor(db: DatabaseSync, userId: number, limit = 10): Notification[] {
  return db
    .prepare(`SELECT * FROM notifications WHERE user_id = ? AND send_after <= ? ORDER BY id DESC LIMIT ?`)
    .all(userId, Date.now(), limit) as Notification[];
}
