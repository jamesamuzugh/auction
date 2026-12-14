import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/server.ts";
import { formatMoney } from "@/lib/money.ts";
import type { OrderStatus } from "@/lib/auctions.ts";
import { DISPUTE_REASONS, failedDeliverySplit, saleSplit } from "@/lib/escrow.ts";
import { deliveryRates } from "@/lib/delivery.ts";
import { BANDS, SIZES } from "@/lib/places.ts";
import { CODE_TTL_MS, DOC_TYPES } from "@/lib/verify.ts";
import { ORDER_LABEL } from "@/lib/format.ts";
import {
  disputeWindowHours,
  feePercent,
  hoursText,
  MAX_AUCTION_DAYS,
  MAX_CODE_ATTEMPTS,
  MAX_DELIVERY_ATTEMPTS,
  MIN_AGE,
} from "@/lib/rules.ts";

/*
 * KEEP THIS PAGE IN STEP WITH THE SITE.
 * Every number on it comes from src/lib/rules.ts, the delivery price table or the lists the app
 * itself uses, so those update on their own. Wording does not: when a change alters how
 * bidding, paying, delivery, disputes, payouts or verification work, update this page in the
 * same pull request (see CLAUDE.md).
 */

export const metadata: Metadata = {
  title: "How it works · Bidwell",
  description: "Quick answers on bidding, verification, paying, escrow, delivery codes, failed deliveries, problems and payouts.",
};

export const dynamic = "force-dynamic";

/** Plain-language meaning of every order status. Typed so a new status can't be added without explaining it here. */
const STATUS_HELP: Record<OrderStatus, string> = {
  awaiting_address: "You won. Add the address you want the item delivered to, so we can price delivery.",
  awaiting_payment: "Delivery is priced. The winner pays the winning bid plus delivery.",
  paid: "Bidwell has the money and is holding it. The seller now hands the item to a Bidwell delivery partner.",
  shipped: "A delivery partner has the item and is bringing it to the winner.",
  delivered: "The partner confirmed delivery. The winner can accept the item or report a problem before the check period ends.",
  returning: "Delivery failed every allowed time, so the partner is taking the item back to the seller.",
  returned: "The item is back with the seller. The winner gets a partial refund (see Failed delivery).",
  disputed: "The winner reported a problem. The money is frozen until Bidwell decides.",
  completed: "Done. The seller has been paid.",
  refunded: "The winner's money is being, or has been, sent back.",
  cancelled: "The order was cancelled.",
};

const SECTIONS = [
  ["quick", "Quick answers"],
  ["verify", "Getting verified"],
  ["bidding", "Bidding"],
  ["winning", "Winning and paying"],
  ["escrow", "Escrow"],
  ["delivery", "Delivery"],
  ["problems", "Reporting a problem"],
  ["failed", "Failed delivery"],
  ["fees", "Fees"],
  ["selling", "Selling"],
  ["payouts", "Getting paid"],
  ["statuses", "Order statuses"],
] as const;

export default function HowItWorks() {
  const rates = deliveryRates(db());
  const fee = feePercent();
  const checkWindow = hoursText(disputeWindowHours());
  const codeMinutes = Math.round(CODE_TTL_MS / 60_000);

  // A worked example using today's real delivery price for a medium item within the same region.
  const bid = 50_000;
  const delivery = rates.medium.same_region;
  const sale = saleSplit({ total_cents: bid + delivery, delivery_fee_cents: delivery });
  const failed = failedDeliverySplit({ total_cents: bid + delivery, delivery_fee_cents: delivery, return_fee_cents: delivery });

  return (
    <div className="help">
      <section className="hero" style={{ paddingBottom: 0 }}>
        <h1>
          How <span className="hl">Bidwell</span> works
        </h1>
        <p className="muted">
          The short version: bid, win, pay Bidwell, and we hold the money until a Bidwell delivery partner hands you the item. Sellers
          get paid once the buyer is happy. Jump to whatever you&apos;re stuck on.
        </p>
      </section>

      <nav className="chips toc" aria-label="On this page">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="chip">
            {label}
          </a>
        ))}
      </nav>

      <section id="quick" className="card pad">
        <h2>Quick answers</h2>
        <dl className="qa">
          <dt>Who gets my money when I pay?</dt>
          <dd>Bidwell does, not the seller. We hold it until the item reaches you and you&apos;re happy with it.</dd>
          <dt>What does Bidwell charge?</dt>
          <dd>
            {fee}% of what the buyer pays, taken out of the seller&apos;s payout. Buyers pay no extra fee, just the winning bid plus
            delivery.
          </dd>
          <dt>What&apos;s my delivery code for?</dt>
          <dd>
            It&apos;s a 6-digit code on your order page. Give it to the delivery partner only once the item is in your hands. It proves
            you received it.
          </dd>
          <dt>How long do I have to report a problem?</dt>
          <dd>{checkWindow} after the delivery partner confirms delivery. After that the seller is paid automatically.</dd>
          <dt>What if nobody is home?</dt>
          <dd>
            The partner can try {MAX_DELIVERY_ATTEMPTS} times. After {MAX_DELIVERY_ATTEMPTS} failed attempts the item goes back to the
            seller and you get a partial refund.
          </dd>
          <dt>When do sellers get paid?</dt>
          <dd>As soon as the buyer accepts the item, or {checkWindow} after delivery if no problem is reported.</dd>
          <dt>Why can&apos;t I bid or sell yet?</dt>
          <dd>
            You need to finish verification first: confirm your phone and have your ID checked on the{" "}
            <Link href="/account/verify">Verify page</Link>.
          </dd>
        </dl>
      </section>

      <section id="verify" className="card pad">
        <h2>Getting verified</h2>
        <p>Everyone who bids or sells is verified once. It keeps out fake bids and fake sellers. There are two steps:</p>
        <ol className="flow">
          <li>
            <strong>Confirm your phone.</strong> We text you a 6-digit code. It works for {codeMinutes} minutes. Each phone number can
            only be verified on one account.
          </li>
          <li>
            <strong>Check your ID.</strong> Upload a photo of your {listOf(DOC_TYPES.map((d) => d.label))}, plus a selfie of you
            holding it. A Bidwell team member compares them, usually within one working day. Each ID can only be used on one account,
            and you must be {MIN_AGE} or older.
          </li>
        </ol>
        <p className="muted small">
          If your ID is turned down, the Verify page tells you why so you can fix it and send it again. Anyone can browse without
          verifying.
        </p>
      </section>

      <section id="bidding" className="card pad">
        <h2>Bidding</h2>
        <ul className="flow">
          <li>
            The first bid must be at least the <strong>starting bid</strong>. After that, each bid must beat the current one by at least
            the <strong>minimum increment</strong> the seller set. The bid box always shows the lowest amount you can bid.
          </li>
          <li>
            Every auction ends at a fixed time shown by the countdown. When it ends, the <strong>highest bidder wins</strong>.
          </li>
          <li>You can&apos;t bid on your own listing, and you can&apos;t outbid yourself while you&apos;re already the highest bidder.</li>
          <li>Other bidders only see a shortened version of your name.</li>
          <li>Only bid what you&apos;re ready to pay. If you win, the item is yours to pay for.</li>
        </ul>
      </section>

      <section id="winning" className="card pad">
        <h2>Winning and paying</h2>
        <ol className="flow">
          <li>
            <strong>Add your delivery address</strong> on the order page. Delivery is priced from the item&apos;s size and how far it
            travels (see <a href="#delivery">Delivery</a>). You can change the address until you pay.
          </li>
          <li>
            <strong>Pay the total</strong>: your winning bid plus delivery, through Paystack (card, bank or mobile money). If online
            payment isn&apos;t available, pay Bidwell using the details we send and we&apos;ll mark it paid for you.
          </li>
          <li>
            Bidwell <strong>holds your payment</strong> in escrow. The seller is told to hand the item to a delivery partner.
          </li>
        </ol>
      </section>

      <section id="escrow" className="card pad">
        <h2>Escrow: how we keep your money safe</h2>
        <p>The seller never touches your money until you have the item. Here&apos;s what happens to it:</p>
        <ol className="flow">
          <li>You pay. Bidwell holds the money.</li>
          <li>The delivery partner hands you the item and confirms it with your delivery code or your signature.</li>
          <li>
            You have <strong>{checkWindow}</strong> to check the item. In that time you can:
            <ul>
              <li>
                <strong>Accept it</strong>: the seller is paid straight away.
              </li>
              <li>
                <strong>Report a problem</strong>: the money is frozen until Bidwell decides (see{" "}
                <a href="#problems">Reporting a problem</a>).
              </li>
            </ul>
          </li>
          <li>If you do neither, the seller is paid automatically when the {checkWindow} are up.</li>
        </ol>
      </section>

      <section id="delivery" className="card pad">
        <h2>Delivery and your delivery code</h2>
        <ul className="flow">
          <li>All deliveries are made by Bidwell delivery partners. The seller hands the item over once you&apos;ve paid.</li>
          <li>
            When the item is on its way, your order page shows a <strong>6-digit delivery code</strong>. Only you (and Bidwell) can
            see it. <strong>Don&apos;t share it until the item is in your hands.</strong>
          </li>
          <li>
            The partner enters your code to confirm delivery. If the code is entered wrong {MAX_CODE_ATTEMPTS} times, or you
            can&apos;t get to it, the partner takes your signature on their phone instead.
          </li>
          <li>Confirming delivery starts your {checkWindow} to check the item.</li>
        </ul>
        <h3>Delivery prices</h3>
        <p className="small muted">
          Priced by the item&apos;s size (the seller picks it when listing) and the distance from where the item is collected to your
          address. A return trip costs the same as the delivery.
        </p>
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Size</th>
                {BANDS.map((b) => (
                  <th key={b.value} className="num">
                    {b.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SIZES.map((s) => (
                <tr key={s.value}>
                  <td>
                    <strong>{s.label}</strong>
                    <div className="small muted">{s.hint}</div>
                  </td>
                  {BANDS.map((b) => (
                    <td key={b.value} className="num">
                      {formatMoney(rates[s.value][b.value])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section id="problems" className="card pad">
        <h2>Reporting a problem</h2>
        <p>
          If something&apos;s wrong, use <strong>Report a problem</strong> on your order page. You can do this any time after paying,
          up until {checkWindow} after delivery. You can report:
        </p>
        <ul className="flow">
          {DISPUTE_REASONS.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <p>Once you report, the money is frozen. The seller can reply, and Bidwell reviews both sides and then either:</p>
        <ul className="flow">
          <li>
            <strong>refunds you</strong> in full,
          </li>
          <li>
            <strong>pays the seller</strong>, or
          </li>
          <li>
            <strong>lets the order carry on</strong> (for example, a late parcel that&apos;s still coming). If it was already
            delivered, you get a fresh {checkWindow} to check it.
          </li>
        </ul>
        <p className="muted small">Bidwell always explains its decision on the order page, and both sides can see it.</p>
      </section>

      <section id="failed" className="card pad">
        <h2>Failed delivery</h2>
        <ul className="flow">
          <li>
            If nobody can receive the item, the partner records a failed attempt with a photo taken at your address and its location.
            You can see each attempt on your order page.
          </li>
          <li>
            After <strong>{MAX_DELIVERY_ATTEMPTS} failed attempts</strong>, the item goes back to the seller at the buyer&apos;s cost.
            The seller gets a return code to give the partner when it arrives.
          </li>
          <li>
            Once it&apos;s back with the seller, the buyer is refunded what they paid <strong>minus</strong> the {fee}% Bidwell fee,
            the delivery fee and the return fee (the same as the delivery fee).
          </li>
        </ul>
      </section>

      <section id="fees" className="card pad">
        <h2>Fees, with an example</h2>
        <p>
          Bidwell&apos;s fee is <strong>{fee}% of the total the buyer pays</strong> (winning bid plus delivery). It comes out of the
          seller&apos;s payout. Buyers pay nothing on top. The delivery fee pays for the delivery.
        </p>
        <p className="small muted">
          Example: a medium item won for {formatMoney(bid)}, delivered within the same region for {formatMoney(delivery)}.
        </p>
        <div className="two">
          <div className="table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>If the sale completes</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Buyer pays</td><td className="num">{formatMoney(sale.total)}</td></tr>
                <tr><td>Bidwell fee ({fee}%)</td><td className="num">−{formatMoney(sale.fee)}</td></tr>
                <tr><td>Delivery</td><td className="num">−{formatMoney(sale.delivery)}</td></tr>
                <tr><th>Seller receives</th><th className="num">{formatMoney(sale.seller)}</th></tr>
              </tbody>
            </table>
          </div>
          <div className="table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>If delivery fails {MAX_DELIVERY_ATTEMPTS} times</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Buyer paid</td><td className="num">{formatMoney(failed.total)}</td></tr>
                <tr><td>Bidwell fee ({fee}%)</td><td className="num">−{formatMoney(failed.fee)}</td></tr>
                <tr><td>Delivery and return</td><td className="num">−{formatMoney(failed.delivery + failed.returnFee)}</td></tr>
                <tr><th>Buyer gets back</th><th className="num">{formatMoney(failed.refund)}</th></tr>
              </tbody>
            </table>
          </div>
        </div>
        <p className="muted small">If Bidwell refunds a buyer after a reported problem, the buyer gets the full amount back.</p>
      </section>

      <section id="selling" className="card pad">
        <h2>Selling an item</h2>
        <ol className="flow">
          <li>Verify your account, then go to <Link href="/sell">Sell an item</Link>.</li>
          <li>
            Add a title, description, photo, category and condition. Pick the item&apos;s <strong>size</strong> and where it will be
            collected from, because both set the delivery price.
          </li>
          <li>
            Set a <strong>starting bid</strong>, a <strong>minimum increment</strong> and when the auction ends (up to{" "}
            {MAX_AUCTION_DAYS} days away).
          </li>
          <li>You can cancel a listing until someone bids. After the first bid it has to run to the end.</li>
          <li>
            When the winner pays, hand the item to the Bidwell delivery partner you choose on the order page. Don&apos;t hand it over
            before the order shows <em>Paid</em>.
          </li>
        </ol>
      </section>

      <section id="payouts" className="card pad">
        <h2>Getting paid (sellers)</h2>
        <ul className="flow">
          <li>
            Add where you want to be paid, a bank account or mobile money, on <Link href="/account/payouts">Payouts</Link>.
          </li>
          <li>
            You&apos;re paid as soon as the buyer accepts the item, or {checkWindow} after delivery if they don&apos;t report a problem.
          </li>
          <li>You receive the total the buyer paid, less the {fee}% Bidwell fee and the delivery fee.</li>
          <li>
            If the buyer reports a problem, your payout waits until Bidwell decides. You can reply to the report on the order page.
          </li>
          <li>If you haven&apos;t added payout details yet, the money waits for you and is sent as soon as you add them.</li>
        </ul>
      </section>

      <section id="statuses" className="card pad">
        <h2>What does my order status mean?</h2>
        <div className="table-wrap">
          <table className="list">
            <tbody>
              {(Object.keys(STATUS_HELP) as OrderStatus[]).map((s) => (
                <tr key={s}>
                  <th style={{ width: "34%" }}>{ORDER_LABEL[s] ?? s}</th>
                  <td>{STATUS_HELP[s]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="muted small" style={{ textAlign: "center" }}>
        Still stuck? Open your order page: it shows what happens next and every step so far.
      </p>
    </div>
  );
}

function listOf(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}
