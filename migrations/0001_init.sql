-- emlog initial schema. Timestamps are Unix epoch milliseconds (INTEGER).
-- created_at columns are writable so old Notion/Doc/email posts can be imported with original dates.

CREATE TABLE users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  username        TEXT NOT NULL UNIQUE,
  display_name    TEXT NOT NULL,
  avatar_image_id TEXT,
  created_at      INTEGER NOT NULL
);

CREATE TABLE posts (
  id           TEXT PRIMARY KEY,
  author_id    TEXT NOT NULL REFERENCES users(id),
  title        TEXT NOT NULL DEFAULT '',
  slug         TEXT NOT NULL,
  body_json    TEXT NOT NULL DEFAULT '{"type":"doc","content":[]}',
  body_md      TEXT NOT NULL DEFAULT '',
  body_text    TEXT NOT NULL DEFAULT '',
  state        TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'shared', 'public')),
  rev          INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  shared_at    INTEGER,
  published_at INTEGER,
  source       TEXT NOT NULL DEFAULT 'emlog',
  UNIQUE (author_id, slug)
);
CREATE INDEX posts_state_created ON posts (state, created_at DESC);
CREATE INDEX posts_author ON posts (author_id, updated_at DESC);

CREATE TABLE images (
  id         TEXT PRIMARY KEY,
  post_id    TEXT REFERENCES posts(id),
  r2_key     TEXT NOT NULL UNIQUE,
  width      INTEGER,
  height     INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX images_post ON images (post_id);

CREATE TABLE comments (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES posts(id),
  parent_id  TEXT REFERENCES comments(id),
  author_id  TEXT NOT NULL REFERENCES users(id),
  body_md    TEXT NOT NULL,
  quote      TEXT,
  prefix     TEXT,
  suffix     TEXT,
  pos_hint   INTEGER,
  created_at INTEGER NOT NULL,
  edited_at  INTEGER,
  deleted_at INTEGER
);
CREATE INDEX comments_post ON comments (post_id, created_at);

CREATE TABLE reactions (
  id          TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id   TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id),
  emoji       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (target_type, target_id, user_id, emoji)
);
CREATE INDEX reactions_target ON reactions (target_type, target_id);

CREATE TABLE read_state (
  user_id      TEXT NOT NULL REFERENCES users(id),
  post_id      TEXT NOT NULL REFERENCES posts(id),
  last_read_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE subscribers (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  confirm_token     TEXT UNIQUE,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  created_at        INTEGER NOT NULL
);

CREATE TABLE comment_notifications (
  id           TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES users(id),
  comment_id   TEXT NOT NULL REFERENCES comments(id),
  created_at   INTEGER NOT NULL,
  sent_at      INTEGER
);
CREATE INDEX comment_notifications_pending ON comment_notifications (recipient_id, sent_at, created_at);

-- Auth. Only SHA-256 hashes of tokens are stored, never the tokens themselves.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE magic_links (
  token_hash TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX magic_links_email ON magic_links (email, created_at);
