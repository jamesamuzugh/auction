/**
 * Safety switch for launch. With LIVE_MODE=1 the site refuses to run until every test-only
 * setting is off and every real one is set, so a half-finished switch to real money can't
 * happen quietly.
 */

/** True while the site uses pretend payments or shows text-message codes or email links on screen. */
export function testMode(): boolean {
  const sms = process.env.SMS_PROVIDER ?? "";
  const email = process.env.EMAIL_PROVIDER ?? "";
  return process.env.PAYMENTS_DEMO === "1" || sms === "demo" || (!sms && process.env.NODE_ENV !== "production") || email !== "smtp";
}

/** What's wrong with the setup for real money, or an empty list. */
export function liveProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  if (env.PAYMENTS_DEMO === "1") out.push("PAYMENTS_DEMO must be 0 (anyone could pay with the demo checkout)");
  if (!/^sk_live_/.test(env.PAYSTACK_SECRET_KEY ?? "")) out.push("PAYSTACK_SECRET_KEY must be a live key (sk_live_...)");
  const sms = env.SMS_PROVIDER ?? "";
  if (sms === "hubtel") {
    if (!env.HUBTEL_CLIENT_ID || !env.HUBTEL_CLIENT_SECRET) out.push("HUBTEL_CLIENT_ID and HUBTEL_CLIENT_SECRET must be set");
  } else if (sms === "arkesel") {
    if (!env.ARKESEL_API_KEY) out.push("ARKESEL_API_KEY must be set");
  } else out.push("SMS_PROVIDER must be hubtel or arkesel (demo shows codes on screen)");
  if (env.EMAIL_PROVIDER !== "smtp") out.push("EMAIL_PROVIDER must be smtp (demo shows confirm links on screen)");
  else if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) out.push("SMTP_HOST, SMTP_USER and SMTP_PASS must be set");
  if ((env.CRON_SECRET ?? "").length < 16) out.push("CRON_SECRET must be at least 16 characters");
  if (!(env.ADMIN_EMAILS ?? "").trim()) out.push("ADMIN_EMAILS must be set");
  if (!(env.ADMIN_PHONES ?? "").trim()) out.push("ADMIN_PHONES must be set (each admin's phone, checked by text message)");
  if (!/^https:\/\//.test(env.APP_URL ?? "")) out.push("APP_URL must be the site's https:// address");
  return out;
}

let checked = false;

/** Throws, so every page shows an error, if LIVE_MODE=1 and the setup isn't safe. */
export function assertLiveConfig() {
  if (checked || process.env.LIVE_MODE !== "1") return;
  const problems = liveProblems();
  if (problems.length) throw new Error(`LIVE_MODE is on but the setup isn't safe for real money:\n- ${problems.join("\n- ")}`);
  checked = true;
}
