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

/** Bidwell's cut, in percent of the total the winner pays (winning bid + delivery). Deducted from the seller's payout. */
export function feePercent(): number {
  const n = Number(process.env.PLATFORM_FEE_PERCENT ?? 5);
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

/** Members must be at least this old (checked against the date of birth on their ID). */
export const MIN_AGE = 18;

/** Longest an auction can run. */
export const MAX_AUCTION_DAYS = 90;

/** "6 hours", "1 hour", "1.5 hours". */
export function hoursText(h: number): string {
  const n = Math.round(h * 10) / 10;
  return `${n} ${n === 1 ? "hour" : "hours"}`;
}
