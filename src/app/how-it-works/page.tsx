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
  ANTI_SNIPE_MINUTES,
  BIG_BID_MULTIPLE,
  DAY_END_HOUR,
  DAY_START_HOUR,
  dispatchDeadlineHours,
  disputeWindowHours,
  feeBase,
  feePercent,
  hoursText,
  LONG_CHECK_CATEGORIES,
  longCheckHours,
  LOGIN_LOCK_MINUTES,
  MAX_AUCTION_DAYS,
  MAX_CODE_ATTEMPTS,
  MAX_DELIVERY_ATTEMPTS,
  MAX_DISTANCE_FROM_PIN_M,
  MAX_LOGIN_FAILURES,
  MAX_STRIKES,
  MIN_AGE,
  MIN_HOURS_BETWEEN_ATTEMPTS,
  paymentDeadlineHours,
  PAYOUT_HOLD_HOURS,
  EMAIL_LINK_HOURS,
  failedAttemptPay,
  insuredCourierAbove,
  riderSharePercent,
} from "@/lib/rules.ts";
import { MAX_DISPUTE_PHOTOS } from "@/lib/escrow.ts";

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
  paid: "Bidwell has the money and is holding it. The seller gets the item ready and Bidwell assigns a delivery partner to collect it.",
  shipped: "A delivery partner is collecting the item from the seller (and photographing it), or has it and is bringing it to the winner.",
  delivered:
    "The partner confirmed delivery. The winner can accept the item or report a problem before the check period ends. If the partner used a signature instead of the code, Bidwell checks their proof first.",
  returning:
    "The item is going back to the seller: either delivery failed every allowed time, or Bidwell upheld the winner's report and a partner is collecting it.",
  returned:
    "The item is back with the seller. The winner is refunded: in part after a failed delivery, and after an upheld report in full unless Bidwell found them responsible for some of the return trip.",
  disputed: "The winner reported a problem. The money is frozen until Bidwell decides.",
  completed: "Done. The seller has been paid.",
  refunded: "The winner's money is being, or has been, sent back.",
  cancelled: "The order was cancelled, usually because it wasn't paid in time.",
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
  ["riders", "Delivery partners"],
  ["selling", "Selling"],
  ["payouts", "Getting paid"],
  ["safety", "Staying safe"],
  ["statuses", "Order statuses"],
] as const;

export default function HowItWorks() {
  const rates = deliveryRates(db());
  const fee = feePercent();
  const feeOn = feeBase() === "total" ? "the total the buyer pays (winning bid plus delivery)" : "the winning bid";
  const checkWindow = `${hoursText(disputeWindowHours())} of daytime`;
  const longWindow = `${hoursText(Math.max(longCheckHours(), disputeWindowHours()))} of daytime`;
  const payWithin = hoursText(paymentDeadlineHours());
  const readyWithin = hoursText(dispatchDeadlineHours());
  const daytime = `${String(DAY_START_HOUR).padStart(2, "0")}:00 to ${DAY_END_HOUR}:00`;
  const codeMinutes = Math.round(CODE_TTL_MS / 60_000);

  // A worked example using today's real delivery price for a medium item within the same region.
  const bid = 50_000;
  const delivery = rates.medium.same_region;
  const sale = saleSplit({ amount_cents: bid, total_cents: bid + delivery, delivery_fee_cents: delivery });
  const failed = failedDeliverySplit({ amount_cents: bid, total_cents: bid + delivery, delivery_fee_cents: delivery, return_fee_cents: delivery });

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
            {fee}% of {feeOn}, taken out of the seller&apos;s payout. It also covers the cost of processing payments. Buyers pay no extra
            fee, just the winning bid plus delivery.
          </dd>
          <dt>What&apos;s my delivery code for?</dt>
          <dd>
            It&apos;s a 6-digit code on your order page. Give it to the delivery partner only once the item is in your hands. It proves
            you received it.
          </dd>
          <dt>How long do I have to report a problem?</dt>
          <dd>
            {checkWindow} after the delivery partner confirms delivery ({longWindow} for {listOf(LONG_CHECK_CATEGORIES).toLowerCase()}).
            Only daytime hours count, {daytime} Ghana time. After that the seller is paid automatically. We text you when it&apos;s
            delivered and an hour before the seller is paid.
          </dd>
          <dt>How long do I have to pay?</dt>
          <dd>
            {payWithin} after the auction ends. If you don&apos;t pay, you get a strike and the item is offered to the next-highest bidder.
          </dd>
          <dt>What if nobody is home?</dt>
          <dd>
            The partner can try {MAX_DELIVERY_ATTEMPTS} times, at least {hoursText(MIN_HOURS_BETWEEN_ATTEMPTS)} apart, and we text you after
            each one. After that Bidwell checks the attempts, then the item goes back to the seller and you get a partial refund.
          </dd>
          <dt>When do sellers get paid?</dt>
          <dd>As soon as the buyer accepts the item, or when the check period ends with no problem reported.</dd>
          <dt>Why can&apos;t I bid or sell yet?</dt>
          <dd>
            You need to finish verification first: confirm your email and phone, and have your ID checked on the{" "}
            <Link href="/account/verify">Verify page</Link>.
          </dd>
        </dl>
      </section>

      <section id="verify" className="card pad">
        <h2>Getting verified</h2>
        <p>Everyone who bids or sells is verified once. It keeps out fake bids and fake sellers. There are three steps:</p>
        <ol className="flow">
          <li>
            <strong>Confirm your email.</strong> We email you a link when you sign up (you can ask for another on the Verify page).
            Open it and press <em>Confirm my email</em>. The link works for {hoursText(EMAIL_LINK_HOURS)}.
          </li>
          <li>
            <strong>Confirm your phone.</strong> We text you a 6-digit code. It works for {codeMinutes} minutes. Each phone number can
            only be verified on one account.
          </li>
          <li>
            <strong>Check your ID.</strong> Upload a photo of your {listOf(DOC_TYPES.map((d) => d.label))}, plus a selfie of you
            holding it. A Bidwell team member compares them, usually within one working day. Each person can have only one account: an
            ID, or the same name and date of birth, can&apos;t be used on a second one. You must be {MIN_AGE} or older.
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
            Every auction has an end time shown by the countdown. A bid in the last {ANTI_SNIPE_MINUTES} minutes pushes the end back by{" "}
            {ANTI_SNIPE_MINUTES} minutes, so nobody wins just by bidding at the last second. When it ends, the{" "}
            <strong>highest bidder wins</strong>.
          </li>
          <li>
            A bid more than {BIG_BID_MULTIPLE} times the lowest allowed bid asks you to confirm you mean it.
          </li>
          <li>
            You can&apos;t bid on listings from an account linked to yours (same device, payout account or delivery address). Sellers
            bidding up their own items is banned.
          </li>
          <li>You can&apos;t bid on your own listing, and you can&apos;t outbid yourself while you&apos;re already the highest bidder.</li>
          <li>Other bidders only see a shortened version of your name.</li>
          <li>Only bid what you&apos;re ready to pay. If you win, the item is yours to pay for (see <a href="#winning">Winning and paying</a>).</li>
        </ul>
      </section>

      <section id="winning" className="card pad">
        <h2>Winning and paying</h2>
        <ol className="flow">
          <li>
            You have <strong>{payWithin}</strong> after the auction ends to add your address and pay. If you don&apos;t, you get a
            strike, and the item is offered once to the next-highest bidder at their own bid. They can say no without a strike.
          </li>
          <li>
            <strong>Add your delivery address</strong> on the order page. Delivery is priced from the item&apos;s size and how far it
            travels (see <a href="#delivery">Delivery</a>). You can also drop a map pin at the address. You can change the address
            until you pay, but changing it cancels any checkout you already started.
          </li>
          <li>
            <strong>Pay the total</strong>: your winning bid plus delivery, through Paystack (card, bank or mobile money). If online
            payment isn&apos;t available, pay Bidwell using the details we send and we&apos;ll mark it paid for you.
          </li>
          <li>
            Bidwell <strong>holds your payment</strong> in escrow. The seller has {readyWithin} to get the item ready, or you&apos;re
            refunded in full.
          </li>
        </ol>
        <p className="muted small">
          A strike is given for not paying for an item you won, or for a seller not having a paid item ready. With {MAX_STRIKES} strikes
          an account can&apos;t bid or sell until Bidwell reviews it.
        </p>
      </section>

      <section id="escrow" className="card pad">
        <h2>Escrow: how we keep your money safe</h2>
        <p>The seller never touches your money until you have the item. Here&apos;s what happens to it:</p>
        <ol className="flow">
          <li>You pay. Bidwell holds the money.</li>
          <li>The delivery partner hands you the item and confirms it with your delivery code (or, if that&apos;s impossible, your signature and a photo, which Bidwell checks first).</li>
          <li>
            You have <strong>{checkWindow}</strong> to check the item ({longWindow} for {listOf(LONG_CHECK_CATEGORIES).toLowerCase()}).
            Only hours between {daytime} count, so night-time deliveries don&apos;t eat into it. In that time you can:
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
          <li>If you do neither, the seller is paid automatically when the check period ends. We text you an hour before.</li>
          <li>
            <strong>Nobody from Bidwell will ever ask you to accept an item at the door.</strong> Riders don&apos;t need you to accept
            anything. Check the item in your own time.
          </li>
        </ol>
      </section>

      <section id="delivery" className="card pad">
        <h2>Delivery and your delivery code</h2>
        <ul className="flow">
          <li>
            All deliveries are made by Bidwell delivery partners. Once you&apos;ve paid, the seller gets the item ready and{" "}
            <strong>Bidwell</strong> (not the seller) picks the partner who collects it. A partner can never deliver an order they are
            buying or selling. Items that sold for more than {formatMoney(Math.round(insuredCourierAbove() * 100))} only go with a
            registered, insured courier company.
          </li>
          <li>
            The partner <strong>photographs the item when they collect it</strong> from the seller, and again when they hand it over.
            If it arrives damaged, the two photos show whether it happened on the way.
          </li>
          <li>
            When the item is on its way, we text you a <strong>6-digit delivery code</strong>, and it&apos;s on your order page. Only
            you (and Bidwell) can see it. <strong>Don&apos;t share it until the item is in your hands.</strong>
          </li>
          <li>
            The partner enters your code to confirm delivery. If the code is entered wrong {MAX_CODE_ATTEMPTS} times, or you
            can&apos;t get to it, the partner takes your signature and a photo of the handover instead. A signature delivery is checked
            by Bidwell before your check period starts, and we text you straight away so you can report it if you didn&apos;t get the
            item.
          </li>
          <li>Confirming delivery starts your check period.</li>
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
          up until your check period ends. Add up to {MAX_DISPUTE_PHOTOS} photos to show the problem. You can report:
        </p>
        <ul className="flow">
          {DISPUTE_REASONS.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <p>
          <strong>Auction sales are final.</strong> Changing your mind, or finding it cheaper elsewhere, isn&apos;t a reason to report,
          so check the description and photos before you bid.
        </p>
        <p>
          Once you report, the money is frozen. The seller can reply with their own photos, and Bidwell reviews both sides and then
          either:
        </p>
        <ul className="flow">
          <li>
            <strong>refunds you in full now</strong>, if the item never arrived,
          </li>
          <li>
            <strong>collects the item and then refunds you</strong>, if it isn&apos;t as described, is faulty or is the wrong item. A
            delivery partner picks it up from you and you&apos;re refunded once the seller has it back. Whoever is at fault pays for the
            return trip: usually the seller, who also gets a strike, and you&apos;re refunded in full. If Bidwell finds you were at
            fault, the return trip comes out of your refund. When it&apos;s unclear, Bidwell can split it between you.
          </li>
          <li>
            <strong>refunds you in full and pays the seller</strong>, if the item was fine in the partner&apos;s pickup photo but
            damaged when it reached you. The delivery partner pays for the damage, up to the item&apos;s price.
          </li>
          <li>
            <strong>pays the seller</strong>, or
          </li>
          <li>
            <strong>lets the order carry on</strong> (for example, a late parcel that&apos;s still coming). If it was already
            delivered, your check period starts again.
          </li>
        </ul>
        <p className="muted small">Bidwell always explains its decision on the order page, and both sides can see it.</p>
      </section>

      <section id="failed" className="card pad">
        <h2>Failed delivery</h2>
        <ul className="flow">
          <li>
            If nobody can receive the item, the partner records a failed attempt with a photo taken at your address and the
            phone&apos;s location, which must be accurate. If you dropped a map pin, the partner must be within{" "}
            {MAX_DISTANCE_FROM_PIN_M} m of it. Attempts must be at least {hoursText(MIN_HOURS_BETWEEN_ATTEMPTS)} apart and we text you
            after each one. You can see every attempt on your order page.
          </li>
          <li>
            After <strong>{MAX_DELIVERY_ATTEMPTS} failed attempts</strong>, Bidwell checks them. If they&apos;re genuine, the item goes
            back to the seller at the buyer&apos;s cost and the seller gets a return code to give the partner. If not, the partner has
            to try again. If the partner never came, report a problem straight away.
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
          Bidwell&apos;s fee is <strong>{fee}% of {feeOn}</strong>. It comes out of the seller&apos;s payout and also covers the cost of
          processing payments. Buyers pay nothing on top. The delivery fee pays for the delivery.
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
        <p className="muted small">
          If Bidwell upholds a buyer&apos;s report, or the seller doesn&apos;t have the item ready in time, the buyer gets the full amount
          back.
        </p>
      </section>

      <section id="riders" className="card pad">
        <h2>Delivery partners</h2>
        <p>Bidwell delivery partners are riders and courier companies that Bidwell adds and assigns. They&apos;re paid per job:</p>
        <ul className="flow">
          <li>
            <strong>{riderSharePercent()}% of the delivery fee</strong> for each delivery confirmed with the winner&apos;s code (or a
            signature and photo that Bidwell has checked). Bidwell keeps the rest. The same share of the return fee for taking an item
            back.
          </li>
          <li>
            <strong>{formatMoney(Math.round(failedAttemptPay() * 100))}</strong> for each failed attempt Bidwell accepts.
          </li>
          <li>
            Partners photograph every item at pickup and at handover. An item that was fine at pickup and damaged at handover is the
            partner&apos;s cost, up to its sale price, taken from their pay.
          </li>
          <li>
            Items that sold for more than {formatMoney(Math.round(insuredCourierAbove() * 100))} go only with a registered, insured
            courier company.
          </li>
        </ul>
        <p className="muted small">Partners see what they&apos;ve earned on their Deliveries page. Bidwell pays them what&apos;s owed.</p>
      </section>

      <section id="selling" className="card pad">
        <h2>Selling an item</h2>
        <ol className="flow">
          <li>Verify your account, then go to <Link href="/sell">Sell an item</Link>.</li>
          <li>
            Add a title, description, photo, category and condition. Pick the item&apos;s <strong>size</strong> and where it will be
            collected from, because both set the delivery price. Listings can&apos;t include phone numbers, emails, links or social
            handles: deals made outside Bidwell aren&apos;t protected.
          </li>
          <li>
            Set a <strong>starting bid</strong>, a <strong>minimum increment</strong> and when the auction ends (up to{" "}
            {MAX_AUCTION_DAYS} days away).
          </li>
          <li>You can cancel a listing until someone bids. After the first bid it has to run to the end.</li>
          <li>
            When the winner pays, you have <strong>{readyWithin}</strong> to pack the item and tap <em>ready for collection</em> on the
            order page. Bidwell then assigns a delivery partner and the order page shows who. Only hand it to that partner, and never
            before the order shows <em>Paid</em>. Let them photograph it before they leave. If you miss the deadline the buyer is refunded and you get a strike.
          </li>
        </ol>
      </section>

      <section id="payouts" className="card pad">
        <h2>Getting paid (sellers)</h2>
        <ul className="flow">
          <li>
            Add where you want to be paid, a bank account or mobile money, on <Link href="/account/payouts">Payouts</Link>. We text a
            code to your verified phone before saving.
          </li>
          <li>
            If you change your payout details, payouts wait {hoursText(PAYOUT_HOLD_HOURS)} and we text you, so you can stop it if it
            wasn&apos;t you.
          </li>
          <li>
            You&apos;re paid as soon as the buyer accepts the item, or when the check period ends if they don&apos;t report a problem.
          </li>
          <li>You receive the total the buyer paid, less the {fee}% Bidwell fee (on {feeOn}) and the delivery fee.</li>
          <li>
            If the buyer reports a problem, your payout waits until Bidwell decides. You can reply to the report on the order page.
          </li>
          <li>If you haven&apos;t added payout details yet, the money waits for you and is sent as soon as you add them.</li>
          <li>
            If Bidwell finds an item you sold wasn&apos;t as described, you pay for its trip back, and that comes out of your next
            payouts.
          </li>
        </ul>
      </section>

      <section id="safety" className="card pad">
        <h2>Staying safe</h2>
        <ul className="flow">
          <li>
            <strong>Keep everything on Bidwell.</strong> Sellers and winners only see each other&apos;s first names, and the
            seller only sees your town. If anyone asks you to pay or deal outside Bidwell, say no: you lose the escrow protection.
          </li>
          <li>
            <strong>Never give your delivery code before the item is in your hands</strong>, and never accept an item because a rider
            asks.
          </li>
          <li>
            We text you when you win, when you&apos;re outbid, when your item is on its way and delivered, after each failed delivery,
            and before money is released. Your recent messages are also on <Link href="/account">My account</Link>.
          </li>
          <li>
            After {MAX_LOGIN_FAILURES} wrong passwords, signing in to that account pauses for {LOGIN_LOCK_MINUTES} minutes. Forgot
            your password? <Link href="/forgot">Reset it</Link> with a code texted to your verified phone.
          </li>
          <li>Each person can have one account. Linked accounts can&apos;t bid on each other&apos;s items.</li>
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
