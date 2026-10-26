# emlog

A private two-person blog with inline comments and a small public site. See [PRD.md](PRD.md).

## Tech stack

All TypeScript, all on Cloudflare's free tier plus Resend's.

| Layer | Choice |
| --- | --- |
| Server | One Cloudflare Worker running [Hono](https://hono.dev): the JSON API, server-rendered public pages, image serving, and a 5-minute cron for comment digests |
| Database | Cloudflare D1 (SQLite), plain SQL migrations in `migrations/` |
| Images | Cloudflare R2, served at permanent `/img/<id>` URLs |
| Email | [Resend](https://resend.com) (sign-in, share notices, digests, subscriber emails) |
| App | React 19 single-page app, built with Vite and the Cloudflare Vite plugin, installable as a PWA |
| Editor | [Tiptap](https://tiptap.dev) 3 (open-source core); comments and highlights are custom ProseMirror decorations |
| Image prep | Canvas resizing in the browser; `heic-to` for HEIC when the browser can't decode it |
| Export | `fflate` for zips |
| Tests | Vitest with `@cloudflare/vitest-plugin`, running inside the Workers runtime against local D1/R2 |

## Try it locally

```sh
npm install
cp .dev.vars.example .dev.vars   # put the two author emails in ALLOWED_EMAILS
npm run seed                     # migrations + sample posts, images, comments, subscribers
npm run dev                      # http://localhost:5173/app
```

With `DEV_MODE=true` (in `.dev.vars`), the sign-in screen has one-click buttons for both authors, and the account menu has **Switch to …** so you can play both sides of a conversation. Emails aren't sent locally (`EMAIL_MODE=console`); they land in **Account menu → Dev outbox**, which also has a button to send comment digests now instead of waiting 30 minutes.

- `npm run seed` resets the sample posts (and any comments on them). Your own posts are left alone.
- `npm run dev:reset` wipes the local database and images completely, then seeds.
- `npm test` runs the Worker and content tests inside the Workers runtime against a real local D1/R2.
- `npm run typecheck`

## What's built

| Area | Where |
| --- | --- |
| Editor: Tiptap, Markdown shortcuts, toolbar above the phone keyboard, autosave with saved/saving/not-saved, retry when offline, conflict prompt across devices, word count | `src/app/Editor.tsx` |
| Images: picker, paste, drag-and-drop, several at once; HEIC → JPEG, max 2400px, EXIF stripped (in the browser); inline progress; saves with a placeholder | `src/app/images.ts`, `src/worker/images.ts` |
| Draft / Shared / Public, moving either way, "edited" label, share email to the other author, full-post email to subscribers | `src/app/post-actions.tsx`, `src/worker/posts.ts`, `src/worker/notify.ts` |
| Comments: select any passage, threads with replies, post-level thread, edit/delete your own, reactions on posts and comments, highlights as decorations, side panel (desktop) / bottom sheet (phone), "Earlier comments" for passages that were edited away | `src/app/PostView.tsx`, `src/worker/comments.ts`, `src/shared/content.ts` |
| Comment digest: one email per person after 30 quiet minutes (cron every 5 min) | `src/worker/notify.ts` |
| Public site: home, `/posts/<username>/<slug>` with Open Graph tags and comments, double opt-in subscribe, one-click unsubscribe | `src/worker/public.ts` |
| Feed with unread markers, My drafts, search with highlighted matches, settings (name, photo, theme), dark mode | `src/app/pages.tsx` |
| Export: per-post zip (`post.md` + `images/`), Copy as Markdown, full archive | `src/worker/export.ts` |
| PWA manifest and icons (no offline mode) | `public/` |
| Sign-in: magic link, plus a 6-digit code for the installed iOS app (which doesn't share Safari's cookies) | `src/worker/auth.ts` |

### How it fits together

One Cloudflare Worker (Hono) serves everything:

| Path | What |
| --- | --- |
| `/`, `/posts/*`, `/subscribe*`, `/unsubscribe` | Public site, server-rendered |
| `/app/*` | Private app: Vite + React SPA from static assets |
| `/api/*` | JSON API |
| `/img/<id>` | Permanent image URLs, backed by R2 |

Post bodies are stored as Tiptap JSON. Every save also stores Markdown and plain text derived from it (`src/shared/content.ts`), which are used for search, excerpts, emails, export and comment anchoring. Comments anchor to a quote plus ~32 characters of context on each side; on render they're re-found in the current text, or listed under "Earlier comments" if the passage is gone. They're never stored in the post body.

### Differences from the PRD

- Markdown is produced by a small serializer in `src/shared/content.ts` rather than `@tiptap/markdown`. It covers exactly the formatting the editor allows; there's no Markdown → JSON parser yet (only needed for importing old posts).
- Only drafts that were never shared can be deleted (the PRD doesn't mention deleting).
- Comments live in the read view; the author edits on a separate page.

## Deploy

emlog runs at `https://emlog.app` (a Workers custom domain; the domain is on the same Cloudflare account).

1. **Cloudflare login:** `npx wrangler login`
2. **Database and image bucket:** `npx wrangler d1 create emlog` (paste the `database_id` into `wrangler.jsonc`) and `npx wrangler r2 bucket create emlog-images`. Both already done.
3. **Migrations:** `npm run db:migrate:remote`
4. **Resend:** add and verify `emlog.app` as the sending domain (its DNS records go in Cloudflare), then create an API key with sending access.
5. **Secrets:**
   ```sh
   npx wrangler secret put ALLOWED_EMAILS   # e.g. you@example.com,partner@example.com
   npx wrangler secret put RESEND_API_KEY
   ```
   Never set `DEV_MODE` or `EMAIL_MODE` in production. (`DEV_MODE` is ignored anywhere but localhost regardless.)
6. **Deploy:** `npm run deploy`. The first deploy attaches the Worker to `emlog.app` and creates its DNS record.

Later deploys are just `npm run deploy`, plus `npm run db:migrate:remote` first when there's a new migration.

## Auth notes

- Only addresses in `ALLOWED_EMAILS` can sign in; removing one revokes its sessions on the next request.
- The sign-in email has a link and a 6-digit code. Links and codes work once and expire in 15 minutes; 5 wrong codes lock that code. Max 5 emails per address per 15 minutes. Only SHA-256 hashes are stored.
- The link opens a page with a **Continue** button rather than signing in automatically, so email scanners that open links can't use them up.
- Session cookie: `HttpOnly`, `Secure` on https, `SameSite=Lax`, 30 days, extended while in use. Cross-site form posts are rejected.

## Notes

- `.npmrc` sets `legacy-peer-deps` to work around an npm crash on vitest's optional peer dependencies.
- Timestamps in D1 are Unix epoch milliseconds.
- The HEIC converter (`heic-to`, ~3 MB) only loads when the browser can't decode a HEIC photo itself (Safari can).
