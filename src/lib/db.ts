import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  -- 'courier' accounts belong to a delivery partner and confirm deliveries.
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','courier')),
  company       TEXT,
  -- Verification: a phone confirmed by SMS code, and an ID document checked by a Bidwell admin.
  phone             TEXT,
  phone_verified_at INTEGER,
  id_status         TEXT NOT NULL DEFAULT 'none' CHECK (id_status IN ('none','pending','verified','rejected')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS phone_codes (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  sent_at    INTEGER NOT NULL,
  -- Rate limit: sends in the current hour-long window.
  window_start INTEGER NOT NULL,
  window_sends INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS id_checks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_type      TEXT NOT NULL CHECK (doc_type IN ('ghana_card','passport','drivers_licence','voter_id')),
  doc_number    TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  date_of_birth TEXT NOT NULL,
  front_path    TEXT NOT NULL,
  back_path     TEXT,
  selfie_path   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reason        TEXT,
  reviewed_by   INTEGER REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  reviewed_at   INTEGER
);
CREATE INDEX IF NOT EXISTS id_checks_user ON id_checks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS id_checks_doc ON id_checks(doc_number);

-- Delivery price for each item size and distance band. Admins edit it on /admin.
CREATE TABLE IF NOT EXISTS delivery_rates (
  size       TEXT NOT NULL,
  band       TEXT NOT NULL,
  fee_cents  INTEGER NOT NULL CHECK (fee_cents >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (size, band)
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auctions (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id            INTEGER NOT NULL REFERENCES users(id),
  title                TEXT NOT NULL,
  description          TEXT NOT NULL,
  category             TEXT NOT NULL DEFAULT 'Other',
  condition            TEXT NOT NULL DEFAULT 'Used - Good',
  image_path           TEXT,
  -- Delivery is priced on the item's size and how far it travels from here.
  size                 TEXT NOT NULL DEFAULT 'medium' CHECK (size IN ('small','medium','large','xl')),
  pickup_city          TEXT,
  pickup_region        TEXT,
  starting_bid_cents   INTEGER NOT NULL CHECK (starting_bid_cents > 0),
  min_increment_cents  INTEGER NOT NULL CHECK (min_increment_cents > 0),
  current_bid_cents    INTEGER,
  current_bidder_id    INTEGER REFERENCES users(id),
  bid_count            INTEGER NOT NULL DEFAULT 0,
  starts_at            INTEGER NOT NULL,
  ends_at              INTEGER NOT NULL,
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','cancelled')),
  winner_id            INTEGER REFERENCES users(id),
  created_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auctions_status_end ON auctions(status, ends_at);

CREATE TABLE IF NOT EXISTS bids (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  auction_id   INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bids_auction ON bids(auction_id, amount_cents DESC);
CREATE INDEX IF NOT EXISTS bids_user ON bids(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  auction_id      INTEGER NOT NULL UNIQUE REFERENCES auctions(id),
  buyer_id        INTEGER NOT NULL REFERENCES users(id),
  seller_id       INTEGER NOT NULL REFERENCES users(id),
  amount_cents    INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'awaiting_address'
                  CHECK (status IN ('awaiting_address','awaiting_payment','paid','shipped','delivered',
                                    'returning','returned','disputed','completed','refunded','cancelled')),
  -- What the winner pays: the winning bid plus delivery.
  delivery_fee_cents INTEGER NOT NULL DEFAULT 0,
  total_cents     INTEGER NOT NULL DEFAULT 0,
  -- Failed delivery: after 3 attempts the item goes back to the seller at the winner's cost.
  return_fee_cents INTEGER NOT NULL DEFAULT 0,
  return_code     TEXT,
  returned_at     INTEGER,
  ship_name       TEXT,
  ship_phone      TEXT,
  ship_line1      TEXT,
  ship_line2      TEXT,
  ship_city       TEXT,
  ship_region     TEXT,
  ship_postal     TEXT,
  ship_country    TEXT,
  carrier         TEXT,
  tracking_number TEXT,
  -- Escrow: Bidwell holds the money from payment until it is released to the seller or refunded.
  escrow_status   TEXT NOT NULL DEFAULT 'none' CHECK (escrow_status IN ('none','held','frozen','released','refunded')),
  shipped_at      INTEGER,
  -- Delivery: the partner confirms handover with the buyer's code or signature.
  courier_id      INTEGER REFERENCES users(id),
  delivery_code   TEXT,
  delivery_code_attempts INTEGER NOT NULL DEFAULT 0,
  delivery_method TEXT CHECK (delivery_method IN ('code','signature','admin')),
  delivery_recipient TEXT,
  delivery_signature TEXT,
  accepted_at     INTEGER,
  delivered_at    INTEGER,
  release_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER NOT NULL REFERENCES orders(id),
  provider     TEXT NOT NULL,
  reference    TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL,
  currency     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','success','failed')),
  provider_ref TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_order ON payments(order_id);

CREATE TABLE IF NOT EXISTS disputes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        INTEGER NOT NULL REFERENCES orders(id),
  opened_by       INTEGER NOT NULL REFERENCES users(id),
  reason          TEXT NOT NULL,
  details         TEXT NOT NULL,
  prev_status     TEXT NOT NULL,
  seller_response TEXT,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','refunded','released','resumed')),
  admin_note      TEXT,
  resolved_by     INTEGER REFERENCES users(id),
  created_at      INTEGER NOT NULL,
  resolved_at     INTEGER
);
CREATE INDEX IF NOT EXISTS disputes_order ON disputes(order_id);

CREATE TABLE IF NOT EXISTS payout_accounts (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id),
  method         TEXT NOT NULL CHECK (method IN ('bank','mobile_money')),
  bank_code      TEXT NOT NULL,
  bank_name      TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_name   TEXT NOT NULL,
  recipient_code TEXT,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payouts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  seller_id      INTEGER NOT NULL REFERENCES users(id),
  gross_cents    INTEGER NOT NULL,
  fee_cents      INTEGER NOT NULL,
  delivery_fee_cents INTEGER NOT NULL DEFAULT 0,
  amount_cents   INTEGER NOT NULL,
  currency       TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('waiting_details','pending','processing','paid','failed')),
  reference      TEXT NOT NULL UNIQUE,
  provider       TEXT,
  provider_ref   TEXT,
  failure_reason TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS refunds (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id          INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  payment_reference TEXT,
  provider          TEXT,
  amount_cents      INTEGER NOT NULL,
  currency          TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('pending','processing','processed','failed','manual')),
  provider_ref      TEXT,
  failure_reason    TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS delivery_attempts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL REFERENCES orders(id),
  courier_id INTEGER NOT NULL REFERENCES users(id),
  attempt_no INTEGER NOT NULL,
  note       TEXT NOT NULL,
  photo_path TEXT NOT NULL,
  lat        REAL,
  lng        REAL,
  accuracy_m REAL,
  created_at INTEGER NOT NULL,
  UNIQUE (order_id, attempt_no)
);

-- What delivery partners earn: a share of the delivery fee per confirmed delivery or return,
-- a fixed amount per accepted failed attempt, and (negative) the cost of an item damaged in their care.
CREATE TABLE IF NOT EXISTS rider_earnings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  courier_id   INTEGER NOT NULL REFERENCES users(id),
  order_id     INTEGER NOT NULL REFERENCES orders(id),
  kind         TEXT NOT NULL CHECK (kind IN ('delivery','attempt','return','damage')),
  attempt_id   INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'owed' CHECK (status IN ('owed','paid')),
  note         TEXT,
  created_at   INTEGER NOT NULL,
  paid_at      INTEGER,
  UNIQUE (order_id, kind, attempt_id)
);

-- Money a member owes Bidwell (e.g. a seller's share of a return trip), taken from their next payouts.
CREATE TABLE IF NOT EXISTS member_charges (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  order_id     INTEGER REFERENCES orders(id),
  amount_cents INTEGER NOT NULL,
  left_cents   INTEGER NOT NULL,
  reason       TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

-- Links emailed to confirm an address. Only a hash of the token is kept.
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  email      TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);

-- Text messages waiting to go out. Written inside transactions, sent afterwards by sendNotifications().
CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id),
  phone      TEXT,
  body       TEXT NOT NULL,
  send_after INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','skipped')),
  error      TEXT,
  created_at INTEGER NOT NULL,
  sent_at    INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_due ON notifications(status, send_after);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id DESC);

-- Wrong passwords and sign-ups, counted per email and per network address.
CREATE TABLE IF NOT EXISTS login_failures (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  first_at     INTEGER NOT NULL,
  locked_until INTEGER
);

-- One-time codes: password resets, the admin second step and payout changes.
CREATE TABLE IF NOT EXISTS one_time_codes (
  purpose    TEXT NOT NULL,
  owner      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  data       TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  sent_at    INTEGER NOT NULL,
  PRIMARY KEY (purpose, owner)
);

-- Which browsers each member uses, to spot one person running several accounts.
CREATE TABLE IF NOT EXISTS user_devices (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id  TEXT NOT NULL,
  ip         TEXT,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id)
);
CREATE INDEX IF NOT EXISTS user_devices_device ON user_devices(device_id);

-- Photos sent with a reported problem, by the winner or the seller.
CREATE TABLE IF NOT EXISTS dispute_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  dispute_id INTEGER NOT NULL REFERENCES disputes(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  path       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS order_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status     TEXT NOT NULL,
  note       TEXT,
  created_at INTEGER NOT NULL
);
`;

/** A SQLite connection: just the calls the app uses, so it can run on more than one driver. */
export interface Statement {
  run(...params: SQLValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SQLValue[]): Record<string, unknown> | undefined;
  all(...params: SQLValue[]): Record<string, unknown>[];
}
export interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): Statement;
}
type SQLValue = number | bigint | string | null | Uint8Array;

/**
 * Picks the SQLite driver. Node 22.5+ (a VPS, local development) uses the built-in node:sqlite.
 * Older Node, like the Node 20 that cPanel shared hosting offers, uses node-sqlite3-wasm: SQLite
 * compiled to WebAssembly, so there is no native binary that has to match the server's system
 * libraries. SQLITE_DRIVER=wasm forces the WebAssembly driver (handy for testing it).
 */
function openDatabase(file: string): DatabaseSync {
  if (process.env.SQLITE_DRIVER !== "wasm") {
    let builtin: typeof import("node:sqlite") | undefined;
    try {
      builtin = process.getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | undefined;
    } catch {
      builtin = undefined;
    }
    if (builtin?.DatabaseSync) return plainRows(new builtin.DatabaseSync(file) as unknown as DatabaseSync);
  }
  return openWasm(file);
}

/**
 * node:sqlite returns rows with a null prototype, which React refuses to pass to client
 * components. Copy them into plain objects once, here, so callers never have to think about it.
 */
function plainRows(db: DatabaseSync): DatabaseSync {
  const prepare = db.prepare.bind(db);
  return {
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const st = prepare(sql);
      return {
        run: (...p) => st.run(...p),
        get: (...p) => {
          const r = st.get(...p);
          return r ? { ...r } : undefined;
        },
        all: (...p) => st.all(...p).map((r) => ({ ...r })),
      };
    },
  };
}

function openWasm(file: string): DatabaseSync {
  // Loaded only when needed, so Node 22+ never touches it.
  const req = createRequire(import.meta.url);
  const { Database } = req("node-sqlite3-wasm") as typeof import("node-sqlite3-wasm");
  if (file !== ":memory:") clearStaleLock(file);
  const db = new Database(file);
  // This driver has no shared memory, so no WAL: use a rollback journal instead.
  db.exec("PRAGMA journal_mode = DELETE;");
  // Its statements must be freed by hand. The app uses a fixed set of SQL strings, so prepare
  // each once and keep it, which is also faster.
  const statements = new Map<string, ReturnType<typeof db.prepare>>();
  const stmt = (sql: string) => {
    let st = statements.get(sql);
    if (!st) statements.set(sql, (st = db.prepare(sql)));
    return st;
  };
  const args = (p: SQLValue[]) => (p.length ? p : undefined);
  return {
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const st = stmt(sql);
      return {
        run: (...p) => st.run(args(p)),
        get: (...p) => (st.get(args(p)) ?? undefined) as Record<string, unknown> | undefined,
        all: (...p) => st.all(args(p)) as Record<string, unknown>[],
      };
    },
  };
}

/**
 * The WebAssembly driver locks the database by creating "<file>.lock". If the process is killed
 * mid-write that folder stays behind and every later write would wait forever. Writes take
 * milliseconds, so a lock older than a minute is left over from a crash.
 */
function clearStaleLock(file: string) {
  const lock = `${file}.lock`;
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > 60_000) fs.rmSync(lock, { recursive: true, force: true });
  } catch {
    // No lock: nothing to do.
  }
}

const cache = new Map<string, DatabaseSync>();

/**
 * Where everything the site writes lives: the database, listing photos, ID checks and delivery
 * proofs. Point DATA_DIR outside the app folder in production so a redeploy never touches it.
 */
export function dataDir(): string {
  return process.env.DATA_DIR ?? path.join(process.cwd(), "data");
}

export function dbPath(): string {
  return process.env.DATABASE_PATH ?? path.join(dataDir(), "auction.db");
}

/** Opens (and migrates) the SQLite database. One connection per file per process. */
export function getDb(file: string = dbPath()): DatabaseSync {
  let db = cache.get(file);
  if (!db) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    db = openDatabase(file);
    db.exec(SCHEMA);
    migrate(db);
    cache.set(file, db);
  }
  return db;
}

/** Columns added after a table was first created. CREATE TABLE IF NOT EXISTS won't add them to an existing database. */
const ADDED_COLUMNS: [table: string, column: string, definition: string][] = [
  ["users", "phone", "TEXT"],
  ["users", "phone_verified_at", "INTEGER"],
  ["users", "id_status", "TEXT NOT NULL DEFAULT 'none'"],
  ["auctions", "size", "TEXT NOT NULL DEFAULT 'medium'"],
  ["auctions", "pickup_city", "TEXT"],
  ["auctions", "pickup_region", "TEXT"],
  // Strikes for unpaid wins and items never sent. MAX_STRIKES stops bidding and selling.
  ["users", "strikes", "INTEGER NOT NULL DEFAULT 0"],
  // Deadlines: the winner must pay by pay_by, the seller have it ready by ship_by.
  ["orders", "pay_by", "INTEGER"],
  ["orders", "ship_by", "INTEGER"],
  ["orders", "ready_at", "INTEGER"],
  // 0 for the auction winner, 1 when the item was offered to the runner-up after the winner didn't pay.
  ["orders", "offer_round", "INTEGER NOT NULL DEFAULT 0"],
  // Optional map pin the winner drops at their address, checked against failed-attempt locations.
  ["orders", "ship_lat", "REAL"],
  ["orders", "ship_lng", "REAL"],
  // A signature delivery needs a handover photo and a Bidwell check before the release clock starts.
  ["orders", "delivery_photo", "TEXT"],
  ["orders", "delivery_review", "TEXT"],
  // Why the item is going back: 'failed_delivery' (3 attempts) or 'dispute' (refund after return).
  ["orders", "return_kind", "TEXT"],
  // Bidwell can throw out a failed attempt it doesn't believe.
  ["delivery_attempts", "voided", "INTEGER NOT NULL DEFAULT 0"],
  // A payment that succeeded but didn't match the order (e.g. an old checkout link). Bidwell gives it back.
  ["payments", "mismatch", "INTEGER NOT NULL DEFAULT 0"],
  // Payouts wait until this time after payout details change.
  ["payout_accounts", "hold_until", "INTEGER"],
  // When this session passed the admin text-message check.
  ["sessions", "admin_ok_at", "INTEGER"],
  // Email confirmation by link. Accounts that existed before this was added are counted as confirmed.
  ["users", "email_verified_at", "INTEGER"],
  // A delivery partner that is a registered, insured courier company (needed for expensive items).
  ["users", "insured", "INTEGER NOT NULL DEFAULT 0"],
  // The rider photographs the item when collecting it, so damage on the way can be pinned down.
  ["orders", "pickup_photo", "TEXT"],
  ["orders", "picked_up_at", "INTEGER"],
  // Who pays the return trip after an upheld report: 'seller', 'buyer' or 'split'.
  ["orders", "return_paid_by", "TEXT"],
];

function migrate(db: DatabaseSync) {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      if (table === "users" && column === "email_verified_at") db.exec(`UPDATE users SET email_verified_at = created_at`);
    }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_verified_phone ON users(phone) WHERE phone_verified_at IS NOT NULL`);
}

/** Runs fn inside an IMMEDIATE transaction so concurrent bids serialize on the write lock. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
