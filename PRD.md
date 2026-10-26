# emlog PRD

Oct 25, 2026 · @Bibek Ghimire

## Overview

emlog is a private two-person blog with inline comments, hosted at emlog.app, where either author can promote a post to a small public site with email subscribers. It replaces a Notion database and Substack.

**Goals**

- Writing a post with images feels as good on a phone as on a laptop.
- Inline comment threads are first-class and survive later edits to the post.
- Posts never lose images on the way out: every post exports cleanly to Markdown plus image files.
- Runs for under $10/month, ideally $0 beyond the domain.

**Non-goals (v1)**

- More than two authors, or multiple separate emlogs.
- Real-time co-editing of one post.
- Offline reading or writing, video or GIFs, RSS, analytics, paid subscriptions.
- Importing the Notion, Google Doc or email history (but the data model must not block it later).

## Users and visibility

A post has three states, and only its author moves it between them, in either direction.

| State  | Who can read        | Who can comment | How it gets there                                                  |
| ------ | ------------------- | --------------- | ------------------------------------------------------------------ |
| Draft  | Author only         | Nobody          | Default for a new post                                             |
| Shared | Both authors        | Both authors    | Author taps Share; partner gets an email immediately               |
| Public | Anyone at emlog.app | Both authors    | Author taps Publish publicly; subscribers get an email immediately |

**Roles**

- **Author (exactly 2):** signs in, writes, comments, reacts, publishes. Allowlisted by email in config.
- **Subscriber:** an email address only, no account. Subscribes to the whole blog, not one author. Receives new public posts. Cannot comment or react.
- **Public reader:** anyone. Reads public posts and their comments. Cannot comment or react.

**Rules**

- Posts stay editable in every state. After a post is shared, an edit shows a quiet "edited" label with the last-edited time. No notification, no change history.
- Moving back is allowed: Public to Shared removes the post from the public site, and Shared to Draft hides it from the other author. Sent emails can't be recalled, and existing comments are kept.
- Comments are visible wherever the post is visible, including on the public site. Comments written while a post was private become public with it.

## Functional requirements

### Editor

- Tiptap (open-source core only; no Tiptap Platform features) with a clean, Notion-like writing surface.
- Supported content: headings, bold/italic/strike, links, bullet and numbered lists, blockquote, code block, horizontal rule, images with optional caption. Nothing that can't round-trip to Markdown.
- Markdown shortcuts as you type (`#`, `-`, `>`, `**`).
- Autosave every few seconds while typing; a visible saved / saving / not saved indicator.
- Live word count, and reading time on the read view.
- Mobile: toolbar pinned above the on-screen keyboard; images insertable from camera roll or camera.

### Images

- Insert by picker, paste, or drag-and-drop; multiple at once.
- Converted in the browser before upload: HEIC to JPEG, longest edge capped at 2400 px, EXIF location stripped.
- Upload shows progress inline; the post saves with a placeholder and swaps in the final URL when done.
- Each image gets a permanent URL that never changes, so exported Markdown keeps working.

### Comments and reactions

- Select any text in a Shared or Public post to start a comment thread on it. Threads support replies.
- A post-level thread (no highlighted text) at the bottom of each post.
- Emoji reactions on posts and on individual comments.
- Highlighted passages are visibly marked in the read view; tapping one opens its thread (side panel on desktop, bottom sheet on mobile).
- If the author edits a passage so a comment's text can no longer be found, the thread moves to an "Earlier comments" section at the bottom. It is never deleted or attached to the wrong text.
- Authors can edit and delete their own comments.
- No resolve state.

### Notifications (email)

- **New shared post:** emailed to the other author immediately, with title, first paragraph, and a link.
- **Comments and replies:** batched per recipient. A digest goes out once that recipient has had no new comment for 30 minutes. It lists each comment with its quoted passage and a link to the thread.
- Reactions don't send email.
- **New public post:** emailed to all confirmed subscribers immediately, full post in the email body with images, plus an unsubscribe link.

### Public site

- emlog.app home lists public posts from both authors, newest first, with each author's display name, avatar and date, under a configurable site title.
- Each public post has a clean permalink (`/posts/<username>/<slug>`), Open Graph tags for link previews, and shows its comments.
- A subscribe box takes an email and sends a confirmation link (double opt-in). One-click unsubscribe in every email.
- No RSS.

### Private app

- Sign in with an emailed magic link; only the two allowlisted addresses can sign in.
- Home feed of both authors' Shared and Public posts, newest first, unread posts marked.
- "My drafts" list.
- Search across all posts (title and body) and comments the signed-in author can see, with matched text highlighted in results.
- Dark mode following the system setting, with a manual override.

### PWA

- Installable on iOS and Android home screens via a web app manifest.
- Needs a connection: no offline reading or writing.
- If the connection drops mid-edit, the editor keeps the text, shows "Not saved", and retries until the save succeeds.

### Export

- Any post downloads as a zip: `post.md` (with front matter: title, author, dates, state) plus an `images/` folder, linked by relative paths.
- "Copy as Markdown" with absolute image URLs, for pasting elsewhere.
- A full-archive export of every post, image and comment, as a backup.

## Technical design

Everything runs on Cloudflare's free tier plus Resend's free tier, so the expected bill is $0 a month beyond the domain. All code is TypeScript.

&#91;embedded content: emlog architecture · 1 Worker, 3 services\]

Both the private app and the public site go through one Worker; nothing else runs as a server.

### Stack

| Layer              | Choice                                                | Why                                                                        |
| ------------------ | ----------------------------------------------------- | -------------------------------------------------------------------------- |
| App UI             | Vite + React SPA, installable PWA                     | Simple, installable, one codebase for phone and desktop                    |
| Editor             | Tiptap open-source core + @tiptap/markdown for export | Good mobile editing; comments built in-house                               |
| API + public pages | Hono on a single Cloudflare Worker                    | Same Worker serves the SPA, the JSON API, and server-rendered public pages |
| Database           | Cloudflare D1 (SQLite)                                | Free, no inactivity pausing                                                |
| Images             | Cloudflare R2, served from the Worker at `/img/<id>`  | Free storage, no egress fees, stable URLs                                  |
| Email              | Resend (free: 100/day, 3,000/month)                   | Transactional email + magic links                                          |
| Scheduled jobs     | Worker cron trigger, every 5 minutes                  | Comment digests                                                            |

Supabase was considered and dropped: its free plan pauses projects after about a week of low activity, which a weekly-cadence blog would hit.

### Content format

- A post's body is stored as **Tiptap JSON** (`body_json`); that is the source of truth. The editor loads and saves it directly, with no conversion on the save path.
- On every save the server also regenerates `body_md` (Markdown, via `@tiptap/markdown`) for export, Copy as Markdown and emails, and `body_text` (plain text) for search and comment anchoring. Both can be rebuilt for all posts if the converter changes.
- The editor only offers formatting that converts cleanly to Markdown (see Editor). A test suite converts sample posts JSON → Markdown → JSON and fails on any difference.
- Images are image nodes holding an image id, alt text and caption. Export writes them as `![alt](images/<id>.jpg)` with the caption below; Copy as Markdown uses absolute `/img/<id>` URLs.
- Comments are **not** stored in the post body. This keeps the body clean and means the commenter never writes to the author's document.
- Importing old Markdown (Notion export) is a one-time parse into JSON.

### Comment anchoring

- Each anchored comment stores `quote` (the selected text), `prefix` and `suffix` (about 32 characters on either side), and `pos_hint` (character offset in the post's plain text).
- On render, find every occurrence of `quote` in the plain text; pick the one whose surrounding text best matches `prefix`/`suffix`, breaking ties by closeness to `pos_hint`. No match means the thread is orphaned and shown under "Earlier comments".
- Highlights are drawn as ProseMirror decorations in read mode, never as marks in the document.

### Data model (D1)

- `users` (id, email, username, display_name, avatar_image_id) — the two authors; site title lives in config
- `posts` (id, author_id, title, slug, body_json, body_md, body_text, state, rev, created_at, updated_at, shared_at, published_at, source)
- `images` (id, post_id, r2_key, width, height, created_at)
- `comments` (id, post_id, parent_id, author_id, body_md, quote, prefix, suffix, pos_hint, created_at, edited_at, deleted_at)
- `reactions` (id, target_type, target_id, user_id, emoji) — unique per user, target, emoji
- `read_state` (user_id, post_id, last_read_at)
- `subscribers` (id, email, status, confirm_token, unsubscribe_token, created_at)
- `comment_notifications` (id, recipient_id, comment_id, created_at, sent_at)
- `sessions`, `magic_links`

`posts.source` and a writable `created_at` exist so old Notion, Doc or email entries can be imported later with their original dates.

### Search

Plain SQL `LIKE` over `posts.title`, `posts.body_text` and `comments.body_md`, filtered to what the signed-in author can see. At two people's volume this is fast enough. Avoid D1's FTS5 for now: Cloudflare's D1 export doesn't support databases with virtual tables, which would break the backup path.

### Saving and conflicts

- Every save sends the post's `rev`. If the server's copy is newer (edited on another device), the save is rejected and the author chooses which version to keep.
- A failed save keeps the text in the editor and retries; the browser warns before closing a tab with unsaved changes.
- No service-worker caching of posts or API responses.

### Email jobs

- Share and Publish send emails inline from the request.
- New comments insert one `comment_notifications` row per recipient. The cron finds recipients whose newest unsent row is over 30 minutes old and sends one digest.
- Subscriber emails go out in batches. If the list ever passes \~90 people, the 100/day free cap is the first limit to hit; move to Resend's paid plan or its marketing broadcasts.

### Auth and security

- Magic-link sign-in, allowlist of two emails in an env var, httpOnly session cookie.
- Every API route checks post state and authorship server-side; drafts never leave the author's account.
- Public pages and `/img/` URLs for images in public posts are cacheable; images in non-public posts require a session.

## Build order

Build in this order; each milestone is usable on its own, and the riskiest parts (editor on mobile, comment anchoring) come first.

1. **Skeleton:** Worker + Hono + D1 migrations + R2 binding, magic-link auth for two allowlisted emails, deploy to emlog.app.
2. **Write and share:** Tiptap editor storing JSON with derived Markdown and plain text plus round-trip tests, autosave, image upload with HEIC conversion and resizing, Draft and Shared states, home feed, "edited" label, new-post email. Test on a real iPhone before moving on.
3. **Comments:** text-quote anchoring with unit tests for re-anchoring after edits (moved, reworded, duplicated, deleted passages), threads, post-level thread, reactions, orphaned-comment section, 30-minute digest cron.
4. **Public:** Public state, server-rendered public pages with OG tags, subscribe with double opt-in, unsubscribe, new-public-post email.
5. **PWA:** web app manifest and icons so it installs on iOS and Android home screens. No offline mode.
6. **Polish:** search, dark mode, word count and reading time, unread markers, per-post zip export, Copy as Markdown, full-archive export.

**Done means:** both authors use it for a month without opening Notion, and one post goes from draft to subscribers' inboxes with all images intact.

## Sources

- [Tiptap: open source vs. Platform](https://tiptap.dev/open-source-to-platform) — comments and history are paid Platform features
- [Supabase: project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)
- [Resend: account quotas and limits](https://resend.com/docs/knowledge-base/account-quotas-and-limits)
- [Full-text search on D1 (Zenn)](https://zenn.dev/cybozu_frontend/articles/cloudflare-d1-fts) — quotes Cloudflare's note that D1 export doesn't support virtual tables

* [Tiptap: bidirectional Markdown support](https://tiptap.dev/blog/release-notes/introducing-bidirectional-markdown-support-in-tiptap) — official `@tiptap/markdown`, added in Tiptap 3.7
