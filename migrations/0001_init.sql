-- A year of inboxes, bought with one payment. settling -> active -> expired
CREATE TABLE plans (
  id          TEXT PRIMARY KEY,
  tier        TEXT NOT NULL,          -- inbox | builder | fleet
  owner       TEXT NOT NULL,          -- the paying wallet, lowercase
  status      TEXT NOT NULL,
  max_inboxes INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  address     TEXT,                   -- the address bought with it, if any
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX plans_owner ON plans (owner, status);
CREATE INDEX plans_status ON plans (status, expires_at);

-- An address, once given out, stays with its owner: a row is never deleted after it went live,
-- so nobody else can ever take over mail meant for someone (password resets).
-- .asi inboxes are the exception by nature: the address follows the name.
CREATE TABLE inboxes (
  address     TEXT PRIMARY KEY,       -- johnny@messagebox.live | johnny@asi.messagebox.live
  kind        TEXT NOT NULL,          -- paid | asi
  owner       TEXT NOT NULL,          -- lowercase
  plan_id     TEXT,                   -- paid only
  asi_name    TEXT,                   -- asi only
  status      TEXT NOT NULL,          -- pending | active | closed
  bytes       INTEGER NOT NULL DEFAULT 0,
  day         TEXT,                   -- UTC date of day_count
  day_count   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  checked_at  INTEGER                 -- asi only: last ownership check
);
CREATE INDEX inboxes_owner ON inboxes (owner, status);
CREATE INDEX inboxes_plan ON inboxes (plan_id, status);
CREATE INDEX inboxes_asi ON inboxes (kind, status, checked_at);

CREATE TABLE messages (
  id          TEXT PRIMARY KEY,       -- time-ordered
  inbox       TEXT NOT NULL,
  from_addr   TEXT NOT NULL,          -- envelope sender
  from_name   TEXT,
  subject     TEXT,
  snippet     TEXT,
  attachments INTEGER NOT NULL DEFAULT 0,
  bytes       INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX messages_inbox ON messages (inbox, id);
CREATE INDEX messages_age ON messages (received_at);

-- API tokens, stored as SHA-256. Each reads every inbox its wallet owns.
CREATE TABLE tokens (
  hash        TEXT PRIMARY KEY,
  owner       TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX tokens_owner ON tokens (owner, created_at);

-- Signed requests already used: each signature works once.
CREATE TABLE signatures (
  hash        TEXT PRIMARY KEY,
  used_at     INTEGER NOT NULL
);

-- One row per payment. `key` is what can be spent once, so a payment can't buy two things.
CREATE TABLE payments (
  key          TEXT PRIMARY KEY,
  plan_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,          -- new | renew
  status       TEXT NOT NULL,          -- settling | paid
  rail         TEXT NOT NULL,
  payer        TEXT,
  nonce        TEXT,
  tx           TEXT,
  amount_cents INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  settle_by    INTEGER NOT NULL
);
CREATE INDEX payments_status ON payments (status);
