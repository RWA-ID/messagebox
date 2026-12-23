-- Messages ever stored in this inbox. It numbers message ids in the order they are saved, and never goes back,
-- so a reader's `after` can't pass a message that is still on its way in.
ALTER TABLE inboxes ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
