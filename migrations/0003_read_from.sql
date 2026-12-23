-- Trusted senders only: JSON array of addresses and @domains the agent may read; NULL is everyone.
ALTER TABLE remotes ADD COLUMN read_from TEXT;
