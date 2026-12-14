# Bidwell: auctions for pre-loved goods

An auction site for (mostly used) items. Sellers list an item with a **starting bid**, a
**minimum bid increment** and a **fixed end time**. Buyers bid; when the time runs out the
highest bidder wins, adds a shipping address and pays **Bidwell** through **Paystack**. Bidwell
holds the money in **escrow** while the seller ships, and only pays the seller once the buyer
confirms delivery and **6 hours pass without a reported problem**.

Users can read how all of this works on **`/how-it-works`**, linked from the top menu and footer.
Any change to how the site behaves must update that page in the same PR, and its figures come from
`src/lib/rules.ts`. See [CLAUDE.md](CLAUDE.md).

## Verification

Everyone confirms their email address (a link, valid 24 hours, sent by SMTP with `EMAIL_PROVIDER=smtp`,
or shown on screen when it's empty) and a phone number (6-digit SMS code: 10 minutes to use it, 5 tries, at most 5 texts an
hour) and sends an ID (Ghana Card, passport, driver's licence or voter ID, plus a selfie holding it)
before they can bid or list. Admins approve or reject ID checks on `/admin`. A phone number or ID
number can belong to only one account, and members must be 18 or older. ID photos are private
(`KYC_DIR`, default `data/kyc`) and shown only to the member and admins. SMS goes through Hubtel or
Arkesel (`SMS_PROVIDER`); with neither set in development, the code is shown on screen.

## Delivery partners and who pays when things go wrong

- Riders photograph the item at pickup and at handover. They earn `RIDER_SHARE_PERCENT` (85) of
  the delivery fee per confirmed delivery or return and `FAILED_ATTEMPT_PAY` per accepted failed
  attempt. `/admin` lists what's owed; `/deliveries` shows each rider their pay.
- Items that sold above `INSURED_COURIER_ABOVE` (2000) can only be assigned to partners marked as
  registered, insured courier companies.
- Upheld report, item goes back: the admin picks who pays the return trip (seller, who also gets a
  strike; winner, from their refund; or half each). A seller's share is taken from their next payouts.
- Damaged on the way (fine in the pickup photo): winner refunded in full, seller paid, rider charged
  the sale price against their pay.
- Auction sales are final: there's no "changed my mind" report.

## Delivery prices

Sellers pick a size (small, medium, large, extra large) and the collection city and region when
listing. When the winner adds an address, delivery is priced from an admin-editable table of size by
distance band. Until there is a maps provider for road distance, the bands are same city, same
region and another region. The table starts with placeholder prices; set real ones on `/admin`.

## How escrow works

| Step | Money |
| --- | --- |
| Winner gives an address (and optionally a map pin); delivery is priced on the item's size and distance | Not paid yet. The winner has `PAYMENT_DEADLINE_HOURS` (48) to pay, or gets a strike and the runner-up is offered the item once |
| Winner pays the winning bid plus the delivery fee | Held by Bidwell (`escrow_status = held`). Changing the address cancels any checkout already started |
| Seller marks the item ready for collection within `DISPATCH_DEADLINE_HOURS` (72) | Still held. If the seller misses it, the winner is refunded in full and the seller gets a strike |
| An admin assigns a delivery partner (never the buyer or seller) | Still held; the winner gets a 6-digit delivery code by text and on the order page |
| Partner confirms handover with the winner's code | Still held; the check period starts (6 daytime hours, 24 for electronics, 07:00 to 21:00 only) |
| Partner confirms with a signature instead (needs a handover photo) | Still held; no clock until an admin approves the proof |
| Winner accepts the item | Released at once to the seller: total less the 10% fee (`PLATFORM_FEE_PERCENT`, of the winning bid; `FEE_BASE=total` to include delivery) and the delivery fee |
| Check period passes with no acceptance and no report | Released to the seller |
| Winner reports a problem, with up to 3 photos (any time after paying, until the check period ends) | Frozen until an admin decides |
| Admin decides | Refund now (never arrived), collect the item then refund in full, pay the seller, or let the order continue |
| Partner fails to deliver 3 times (photo + accurate GPS each time, 4 hours apart, near the pin if there is one) | An admin reviews; if genuine the item goes back to the seller, who gives the partner a return code |
| Partner confirms the return | Winner refunded the total less the fee, the delivery fee and the return fee (same as delivery); in full after an upheld report |

- Payouts go to the seller's bank account or mobile money wallet via Paystack Transfers;
  refunds go back through Paystack Refunds. Both are queued, claimed before sending (so they
  can't double-send) and confirmed by webhook; failures show on `/admin` with a Retry button.
- Delivery partners are ordinary accounts an admin promotes on `/admin`. Their `/deliveries`
  page lists parcels with the address and a form to confirm with the code (5 wrong tries, then
  signature only) or a signature drawn on screen. Admins can confirm by hand as a fallback.
- A failed attempt needs a photo taken at the address, the phone's GPS location and a note.
  Photos are stored privately (`PROOF_DIR`, default `data/proofs`) and shown only to the buyer,
  seller, partner and admins.
- `/admin` (emails in `ADMIN_EMAILS`, whose verified phones are in `ADMIN_PHONES`, after a texted
  code each sign-in) shows held and frozen money, orders to assign, delivery checks, open
  reports, payouts, refunds, payments to give back, linked accounts and strikes, and lets an
  admin record an offline payment made into Bidwell's own account.
- Texts (won, outbid, paid, on its way, delivered, failed attempts, 1 hour before release,
  payout changes) are queued in `notifications` and sent by the cron job and page loads. Members
  also see them on My account.
- Releases happen on page loads and from `GET /api/cron/escrow` (send
  `Authorization: Bearer $CRON_SECRET`); schedule that every 5 minutes in production.

## Features

- Accounts (email + password, hashed with scrypt; HTTP-only session cookie)
- Listings with photo, category, condition, starting bid, minimum increment, and an end time
  (preset lengths or a custom date and time)
- Bidding rules enforced on the server inside a write-locked transaction: first bid must meet
  the starting bid, every later bid must beat the current one by at least the increment,
  sellers can't bid on their own items, nobody can bid after the end time
- Live auction page: countdown, current price and bid history refresh every 3 seconds;
  bidder names are masked (`E***r`)
- Automatic close: due auctions are closed on the next request, the winner is recorded and an
  order is opened
- Order tracking: address → payment → paid → shipped (carrier + tracking number) → delivered →
  seller paid, with a history log visible only to the buyer, the seller and admins
- Escrow, disputes, seller payouts and refunds (see above); sellers manage payout details and see
  held/paid amounts at `/account/payouts`
- Payments: Paystack checkout, callback verification and signed webhooks; amounts and currency
  are re-checked with Paystack before an order is marked paid. Other providers plug into
  `src/lib/payments/` (see `types.ts`). If no provider is configured, an admin can record a
  payment made offline into Bidwell's account.
- My account page: items won, auctions you're bidding on (leading / outbid), your listings

## Stack

Next.js 15 (App Router, server actions) · React 19 · TypeScript · SQLite. Runs on Node 20 or newer
with no native modules to compile: on Node 22.5+ it uses the built-in `node:sqlite`; on older Node
(cPanel shared hosting tops out at Node 20) it uses `node-sqlite3-wasm`, SQLite compiled to
WebAssembly. `SQLITE_DRIVER=wasm` forces the WebAssembly driver.

## Running it

```bash
npm install
cp .env.example .env.local      # set currency and Paystack key
npm run seed                    # optional demo data (password123 for all demo users)
npm run dev                     # http://localhost:3000
```

Production: `npm run build && npm start`. Everything the site saves (the database, listing photos,
ID checks, delivery proofs) goes in `DATA_DIR` (default `./data`), which needs persistent disk (a
VPS, cPanel, Railway, Render or Fly volume). Serverless hosts with read-only disks (e.g. Vercel)
would need Postgres and object storage instead.

### cPanel shared hosting (Node.js app / Passenger)

The build needs more memory than a shared plan allows, so build on your own machine (or in CI) and
upload the result:

```bash
npm ci
NEXT_PUBLIC_CURRENCY=GHS npm run package:cpanel   # -> dist/bidwell-cpanel.zip
```

1. In cPanel, **Setup Node.js App** → Create: Node 20, mode Production, application root e.g.
   `bidwell`, URL your (sub)domain, startup file `server.js`. Don't run "NPM install"; the zip has
   everything.
2. Upload `bidwell-cpanel.zip` to the application root with File Manager and extract it.
3. Add the variables from `.env.example` in the app's Environment variables, with
   `DATA_DIR=/home/<user>/bidwell-data` (outside the app root and `public_html`), `APP_URL`,
   `ADMIN_EMAILS`, `ADMIN_PHONES` and a long random `CRON_SECRET`. Restart the app.
4. Cron Jobs → every 5 minutes:
   `curl -fsS -H "Authorization: Bearer <CRON_SECRET>" https://<your-site>/api/cron/escrow >/dev/null`
5. To update: build a new zip, extract it over the old one, restart. `DATA_DIR` is untouched.

Moving to a VPS later: copy `DATA_DIR` across, run the same zip (or `npm run build && npm start`)
under Node 22+, which switches to the faster built-in SQLite automatically. The database file is
ordinary SQLite either way.

### Paystack setup

1. Get your secret key from the Paystack dashboard (Settings → API Keys & Webhooks). Use the
   `sk_test_…` key while testing.
2. Set `PAYSTACK_SECRET_KEY` and `APP_URL` in `.env.local`.
3. Set the webhook URL in the dashboard to `<APP_URL>/api/payments/paystack/webhook`.
4. For automatic seller payouts, turn off transfer OTP ("Confirm transfers before sending") in
   Paystack, and keep enough in your Paystack balance to cover payouts.

To try the full flow without keys, set `PAYMENTS_DEMO=1` to get a pretend checkout. Never turn
that on in production.

### Launch checklist (real money)

1. Start from a fresh `DATA_DIR` (new empty database and folders), so no test accounts, test
   admins or pretend payments carry over.
2. Set `LIVE_MODE=1`. The site refuses to run until demo payments and demo SMS are off and live
   Paystack keys, Hubtel, SMTP email, `CRON_SECRET`, `ADMIN_EMAILS`, `ADMIN_PHONES` and an https
   `APP_URL` are set. Every page shows what's missing.
3. Sign up with each admin email yourself, confirm the emailed link, verify the phone listed in
   `ADMIN_PHONES`, then sign in and confirm the texted code. Admins need both confirmed.
4. Set up the cron job, and check Paystack keeps funds in your balance for payouts.

## Tests

```bash
npm test
```

Covers escrow holds and releases, the daytime check period, disputes (refund /
release / resume), payout and refund processing and retries, bid rules, closing and winner selection, the order/shipping state machine, payment
recording (double notifications, underpayment, wrong currency) and the Paystack client
(endpoint calls and webhook signatures). `tests/loopholes.test.ts` tries each loophole from the
2026-12 review and checks it is closed.

## Not built yet

- Admin moderation of listings (listings with phone numbers, emails or links are refused)
- Changing the email on an account (password resets use the verified phone)
- Paying riders automatically: `/admin` lists what each rider is owed and you mark it paid
- Photos when a rider collects a disputed item from the winner for its return
- Verifying payout account names with Paystack before saving
- Checking Ghana Card details against the national register
