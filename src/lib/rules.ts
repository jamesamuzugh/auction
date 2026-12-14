/**
 * The site's rules in one place: fees, time limits and attempt counts.
 *
 * The app enforces these AND the How it Works page (/how-it-works) quotes them, so changing a
 * number here (or its environment variable) changes both at once. If you change how the site
 * behaves in a way that isn't a number here, update src/app/how-it-works/page.tsx in the same
 * change. See CLAUDE.md.
 *
 * Server-only values read process.env, so import this from server code and server components.
 */

const HOUR = 3_600_000;

/**
 * Bidwell's cut, in percent of the winning bid (see feeBase), deducted from the seller's payout.
 * 10% so it also covers payment processing and transfer costs (James, 2026-12-14).
 */
export function feePercent(): number {
  const n = Number(process.env.PLATFORM_FEE_PERCENT ?? 10);
  return Number.isFinite(n) && n >= 0 && n < 100 ? n : 0;
}

/** After delivery is confirmed, how long the winner has to report a problem before the seller is paid automatically. */
export function disputeWindowHours(): number {
  const n = Number(process.env.DISPUTE_WINDOW_HOURS ?? 6);
  return Number.isFinite(n) && n > 0 ? n : 6;
}

export function disputeWindowMs(): number {
  return disputeWindowHours() * HOUR;
}

/** Failed delivery attempts (each proven with a photo and location) before the item goes back to the seller. */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** Wrong delivery or return code entries allowed before the delivery partner must take a signature instead. */
export const MAX_CODE_ATTEMPTS = 5;

/** A number of whole hours from the environment, or the default when it's missing or invalid. */
function envHours(name: string, fallback: number): number {
  const n = Number(process.env[name] ?? fallback);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * What the fee is a percent of: "item" (the winning bid) or "total" (winning bid plus delivery).
 * FEE_BASE overrides it. Defaults to the item price, so sellers don't pay a fee on delivery.
 */
export function feeBase(): "item" | "total" {
  return process.env.FEE_BASE === "total" ? "total" : "item";
}

/** Items in these categories get the longer check period, because faults take longer to find. */
export const LONG_CHECK_CATEGORIES = ["Electronics", "Phones & Tablets", "Computers"];

/** Check period for electronics, phones and computers. */
export function longCheckHours(): number {
  return envHours("ELECTRONICS_WINDOW_HOURS", 24);
}

/** The check period for an item in this category. */
export function checkHoursFor(category: string | null | undefined): number {
  return category && LONG_CHECK_CATEGORIES.includes(category) ? Math.max(longCheckHours(), disputeWindowHours()) : disputeWindowHours();
}

/**
 * The check period only counts daytime hours (Ghana time, which is UTC all year), so an item
 * delivered late at night isn't released while the buyer sleeps.
 */
export const DAY_START_HOUR = 7;
export const DAY_END_HOUR = 21;

/** The moment `hours` of daytime have passed after `start`. */
export function addDaytimeHours(start: number, hours: number): number {
  let t = start;
  let left = hours * HOUR;
  for (let guard = 0; left > 0 && guard < 10_000; guard++) {
    const d = new Date(t);
    const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), DAY_START_HOUR);
    const dayEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), DAY_END_HOUR);
    if (t < dayStart) t = dayStart;
    else if (t >= dayEnd) t = dayStart + 24 * HOUR;
    else {
      const step = Math.min(left, dayEnd - t);
      t += step;
      left -= step;
    }
  }
  return t;
}

/** When the seller is paid if the buyer neither accepts nor reports a problem. */
export function releaseTimeFor(deliveredAt: number, category: string | null | undefined): number {
  return addDaytimeHours(deliveredAt, checkHoursFor(category));
}

/** How long a winner has to add an address and pay before the order lapses. */
export function paymentDeadlineHours(): number {
  return envHours("PAYMENT_DEADLINE_HOURS", 48);
}

/** How long a seller has, after payment, to have the item ready for collection. */
export function dispatchDeadlineHours(): number {
  return envHours("DISPATCH_DEADLINE_HOURS", 72);
}

/** Strikes (unpaid wins, items never sent) before an account can't bid or sell. */
export const MAX_STRIKES = 2;

/** Failed delivery attempts must be at least this far apart. */
export const MIN_HOURS_BETWEEN_ATTEMPTS = 4;

/** A failed-attempt location must be this accurate, and this close to the winner's pin if they dropped one. */
export const MAX_GPS_ACCURACY_M = 150;
export const MAX_DISTANCE_FROM_PIN_M = 300;

/** A bid in the last few minutes pushes the end time back by this much, so last-second bids can be answered. */
export const ANTI_SNIPE_MINUTES = 2;

/** Bids this many times the lowest allowed bid need the bidder to confirm they mean it. */
export const BIG_BID_MULTIPLE = 5;

/** After payout details change, payouts wait this long so the real owner can react. */
export const PAYOUT_HOLD_HOURS = 24;

/** Wrong passwords allowed in a row before sign-in is paused for that email. */
export const MAX_LOGIN_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 15;

/** Members must be at least this old (checked against the date of birth on their ID). */
export const MIN_AGE = 18;

/** Longest an auction can run. */
export const MAX_AUCTION_DAYS = 90;

/** A non-negative number from the environment, or the default. */
function envNumber(name: string, fallback: number, max = Infinity): number {
  const n = Number(process.env[name] ?? fallback);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
}

/**
 * Riders are paid per confirmed delivery: this percent of the delivery fee goes to the rider,
 * Bidwell keeps the rest (James, 2026-12-14). The same share applies to a return trip.
 */
export function riderSharePercent(): number {
  return envNumber("RIDER_SHARE_PERCENT", 85, 100);
}

/** A fixed amount (in whole currency units) a rider earns for each failed attempt Bidwell accepts. */
export function failedAttemptPay(): number {
  return envNumber("FAILED_ATTEMPT_PAY", 10);
}

/**
 * Items that sold for more than this (whole currency units) must go with a registered, insured
 * courier company rather than an individual rider.
 */
export function insuredCourierAbove(): number {
  return envNumber("INSURED_COURIER_ABOVE", 2000);
}

/** How long the link in a confirm-your-email message works. */
export const EMAIL_LINK_HOURS = 24;

/** "6 hours", "1 hour", "1.5 hours". */
export function hoursText(h: number): string {
  const n = Math.round(h * 10) / 10;
  return `${n} ${n === 1 ? "hour" : "hours"}`;
}
