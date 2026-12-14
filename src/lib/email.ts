/**
 * Sends email (the confirm-your-address link). Pick a provider with EMAIL_PROVIDER:
 *   smtp - SMTP_HOST, SMTP_PORT (465 or 587), SMTP_USER, SMTP_PASS; EMAIL_FROM is the sender,
 *          e.g. "Bidwell <no-reply@example.com>". A cPanel mailbox works.
 *   demo - nothing is sent; the link is shown on screen (development and the test site only)
 */
import nodemailer from "nodemailer";

export type EmailResult = { ok: true; demoLink?: string } | { ok: false; error: string };

export interface EmailProvider {
  name: string;
  send(to: string, subject: string, text: string, link?: string): Promise<EmailResult>;
}

const smtp: EmailProvider = {
  name: "smtp",
  async send(to, subject, text) {
    const port = Number(process.env.SMTP_PORT ?? 465);
    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    try {
      await t.sendMail({ from: process.env.EMAIL_FROM || process.env.SMTP_USER, to, subject, text });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

/** Development stand-in: nothing leaves the server. The caller shows the link on screen. */
const demo: EmailProvider = {
  name: "demo",
  async send(_to, _subject, _text, link) {
    return { ok: true, demoLink: link };
  },
};

export function emailProvider(): EmailProvider {
  const p = process.env.EMAIL_PROVIDER ?? "";
  if (p === "smtp") return smtp;
  if (p === "demo" || !p) return demo;
  throw new Error(`EMAIL_PROVIDER "${p}" isn't supported. Use smtp.`);
}
