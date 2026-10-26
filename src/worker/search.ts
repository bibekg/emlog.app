import { Hono } from "hono";
import { likePattern } from "./data";
import type { AppEnv } from "./types";

const SNIPPET = 70;

/** A window of text around the first match, so results can show and highlight it. */
function snippet(text: string, q: string): string {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i === -1) return text.slice(0, SNIPPET * 2) + (text.length > SNIPPET * 2 ? "…" : "");
  const start = Math.max(0, i - SNIPPET);
  const end = Math.min(text.length, i + q.length + SNIPPET);
  return (start > 0 ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "");
}

/**
 * Plain LIKE search over titles, post text and comments the signed-in author can see.
 * (No FTS5: D1 export can't handle virtual tables, which would break backups.)
 */
export const searchRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const me = c.var.user!;
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) return c.json({ q, posts: [], comments: [] });
  const like = likePattern(q);
  const db = c.env.DB;

  const { results: posts } = await db
    .prepare(
      `SELECT p.id, p.title, p.body_text, p.state, p.updated_at, u.display_name FROM posts p JOIN users u ON u.id = p.author_id
       WHERE (p.state != 'draft' OR p.author_id = ?)
         AND (p.title LIKE ? ESCAPE '\\' OR p.body_text LIKE ? ESCAPE '\\')
       ORDER BY p.updated_at DESC LIMIT 30`,
    )
    .bind(me.id, like, like)
    .all<{ id: string; title: string; body_text: string; state: string; updated_at: number; display_name: string }>();

  const { results: comments } = await db
    .prepare(
      `SELECT c.id, c.parent_id, c.body_md, c.created_at, p.id AS post_id, p.title AS post_title, u.display_name
       FROM comments c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = c.author_id
       WHERE c.deleted_at IS NULL AND p.state != 'draft' AND c.body_md LIKE ? ESCAPE '\\'
       ORDER BY c.created_at DESC LIMIT 30`,
    )
    .bind(like)
    .all<{ id: string; parent_id: string | null; body_md: string; created_at: number; post_id: string; post_title: string; display_name: string }>();

  return c.json({
    q,
    posts: posts.map((p) => ({
      id: p.id,
      title: p.title,
      state: p.state,
      author: p.display_name,
      snippet: snippet(p.body_text, q),
    })),
    comments: comments.map((cm) => ({
      id: cm.id,
      thread_id: cm.parent_id ?? cm.id,
      post_id: cm.post_id,
      post_title: cm.post_title,
      author: cm.display_name,
      snippet: snippet(cm.body_md, q),
    })),
  });
});
