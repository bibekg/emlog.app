-- Who uploaded an image (governs access before it's attached to a post, and avatars).
ALTER TABLE images ADD COLUMN uploader_id TEXT REFERENCES users(id);
ALTER TABLE images ADD COLUMN content_type TEXT NOT NULL DEFAULT 'image/jpeg';

-- A 6-digit code in the sign-in email, typed into the app. Needed for the
-- installed iOS app, which doesn't share cookies with Safari where links open.
ALTER TABLE magic_links ADD COLUMN code_hash TEXT;
ALTER TABLE magic_links ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;

-- The app address to link to from the digest (the cron job has no request to read it from).
ALTER TABLE comment_notifications ADD COLUMN origin TEXT;

CREATE INDEX posts_shared ON posts (state, shared_at DESC);
CREATE INDEX comments_parent ON comments (parent_id);
CREATE INDEX subscribers_status ON subscribers (status);

-- Local development only: emails are written here instead of being sent (EMAIL_MODE=console).
CREATE TABLE dev_outbox (
  id         TEXT PRIMARY KEY,
  to_addr    TEXT NOT NULL,
  subject    TEXT NOT NULL,
  html       TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
