# Working on Bidwell

## Keep the How it Works page current (standing rule)

`/how-it-works` (`src/app/how-it-works/page.tsx`) is the plain-language reference users read when
they don't understand something. It must always match what the site actually does.

- **Any change to site behaviour updates that page in the same pull request.** That covers bidding,
  verification, paying, escrow, delivery and delivery codes, failed deliveries, reporting a problem,
  fees, selling and payouts, and any new order status.
- **Numbers live in `src/lib/rules.ts`** (fee percent, the check window after delivery, delivery
  attempts, code tries, the longest auction, minimum age). The app enforces them and the page quotes
  them, so change them there, never by typing a number into the page or into user-facing text.
  `tests/help.test.ts` fails if the page hardcodes one.
- Delivery prices, ID types, dispute reasons, item sizes and distance bands are read from the same
  tables and lists the app uses, so they update on their own.
- A new order status won't compile until it has an explanation in `STATUS_HELP` on the page.
- When you link to the page from elsewhere (`/how-it-works#section`), the section must exist; the
  test checks this.
- Say in the PR description whether How it Works changed, and why not if it didn't.

## Other conventions

- Changes go through PRs on github.com/jamesamuzugh/auction; don't push to main.
- Run `npm test` and `npx tsc --noEmit` before opening a PR.
- Production runs on Node 20 shared cPanel hosting; see README for `npm run package:cpanel`.
