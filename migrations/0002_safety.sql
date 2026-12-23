-- Mail screening. Messages stored before this have risk NULL: they are screened when first read.
ALTER TABLE messages ADD COLUMN risk TEXT;                                -- low | suspicious | dangerous
ALTER TABLE messages ADD COLUMN reasons TEXT;                             -- JSON [{code, detail, attachment?}]
ALTER TABLE messages ADD COLUMN trust TEXT NOT NULL DEFAULT 'untrusted';  -- untrusted | owner
ALTER TABLE messages ADD COLUMN sender_verified INTEGER NOT NULL DEFAULT 0;

-- Remote control: who may email instructions to an inbox's agent. Outlives a closed inbox, so
-- closing and reopening one never drops the controller. A .asi inbox's goes when its name is sold.
CREATE TABLE remotes (
  inbox       TEXT PRIMARY KEY,
  senders     TEXT NOT NULL,          -- JSON array of lowercase addresses; [] is off
  tag_hash    TEXT NOT NULL,          -- SHA-256 of the secret +tag of the command address
  controller  TEXT NOT NULL,          -- the only wallet that can change this, lowercase
  updated_at  INTEGER NOT NULL
);

-- Instructions already accepted, by DKIM signature: resending one does nothing.
CREATE TABLE commands (
  hash        TEXT PRIMARY KEY,
  used_at     INTEGER NOT NULL
);
