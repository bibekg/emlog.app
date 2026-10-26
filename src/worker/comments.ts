import { Hono } from "hono";
import { ANCHOR_CONTEXT } from "../shared/content";
import { allAuthors } from "./auth";
import { newId } from "./crypto";
import { canComment, canRead, getPost, REACTION_EMOJI, reactionSummaries } from "./data";
import { requestOrigin } from "./origin";
import type { AppEnv } from "./types";

const MAX_COMMENT = 10_000;
const MAX_QUOTE = 2_000;

type CommentRow = {
  id: string;
  post_id: string;
  parent_id: string | null;
  author_id: string;
  body_md: string;
  quote: string | null;
  prefix: string | null;
  suffix: string | null;
  pos_hint: number | null;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  username: string;
  display_name: string;
  avatar_image_id: string | null;
};

/** Comments for a post, threaded by the client. Deleted comments keep their place but lose their text. */
export async function listComments(db: D1Database, postId: string, userId: string | null) {
  const { results } = await db
    .prepare(
      `SELECT c.*, u.username, u.display_name, u.avatar_image_id FROM comments c JOIN users u ON u.id = c.author_id
       WHERE c.post_id = ? ORDER BY c.created_at`,
    )
    .bind(postId)
    .all<CommentRow>();
  const reactions = await reactionSummaries(db, "comment", results.map((r) => r.id), userId);
  return results
    .filter((r) => !r.deleted_at || results.some((x) => x.parent_id === r.id && !x.deleted_at))
    .map((r) => ({
      id: r.id,
      parent_id: r.parent_id,
      body: r.deleted_at ? "" : r.body_md,
      deleted: !!r.deleted_at,
      anchor: r.quote ? { quote: r.quote, prefix: r.prefix ?? "", suffix: r.suffix ?? "", pos_hint: r.pos_hint ?? 0 } : null,
      created_at: r.created_at,
      edited_at: r.edited_at,
      author: { id: r.author_id, username: r.username, display_name: r.display_name, avatar_image_id: r.avatar_image_id },
      reactions: reactions.get(r.id) ?? [],
      mine: r.author_id === userId,
    }));
}

async function commentWithPost(db: D1Database, id: string) {
  const comment = await db.prepare("SELECT * FROM comments WHERE id = ?").bind(id).first<CommentRow>();
  if (!comment) return null;
  const post = await getPost(db, comment.post_id);
  return post ? { comment, post } : null;
}

export const commentRoutes = new Hono<AppEnv>()
  .get("/posts/:id/comments", async (c) => {
    const post = await getPost(c.env.DB, c.req.param("id"));
    if (!post || !canRead(post, c.var.user)) return c.json({ error: "not found" }, 404);
    return c.json({ comments: await listComments(c.env.DB, post.id, c.var.user!.id) });
  })

  /**
   * New comment. Top-level comments may carry an anchor (quote + context) for a
   * highlighted passage; without one it's on the post-level thread. Replies
   * belong to a top-level comment and never carry an anchor.
   */
  .post("/posts/:id/comments", async (c) => {
    const me = c.var.user!;
    const db = c.env.DB;
    const post = await getPost(db, c.req.param("id"));
    if (!post || !canRead(post, me)) return c.json({ error: "not found" }, 404);
    if (!canComment(post, me)) return c.json({ error: "Share the post before commenting." }, 400);

    const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const body = typeof b.body === "string" ? b.body.trim() : "";
    if (!body) return c.json({ error: "Write something first." }, 400);
    if (body.length > MAX_COMMENT) return c.json({ error: "That comment is too long." }, 400);

    let parentId: string | null = null;
    if (b.parent_id !== undefined && b.parent_id !== null) {
      const parent = await db
        .prepare("SELECT id, parent_id FROM comments WHERE id = ? AND post_id = ?")
        .bind(String(b.parent_id), post.id)
        .first<{ id: string; parent_id: string | null }>();
      if (!parent) return c.json({ error: "That thread no longer exists." }, 400);
      parentId = parent.parent_id ?? parent.id; // replies to replies join the same thread
    }

    let anchor: { quote: string; prefix: string; suffix: string; pos_hint: number } | null = null;
    if (!parentId && b.anchor && typeof b.anchor === "object") {
      const a = b.anchor as Record<string, unknown>;
      if (typeof a.quote !== "string" || !a.quote || a.quote.length > MAX_QUOTE) return c.json({ error: "Invalid selection." }, 400);
      if (!post.body_text.includes(a.quote)) {
        return c.json({ error: "That passage has changed since you loaded the post. Reload and try again." }, 409);
      }
      anchor = {
        quote: a.quote,
        prefix: String(a.prefix ?? "").slice(-ANCHOR_CONTEXT),
        suffix: String(a.suffix ?? "").slice(0, ANCHOR_CONTEXT),
        pos_hint: Number.isInteger(a.pos_hint) ? (a.pos_hint as number) : 0,
      };
    }

    const id = newId();
    const now = Date.now();
    const recipients = (await allAuthors(c.env)).filter((u) => u.id !== me.id);
    const origin = requestOrigin(c);
    await db.batch([
      db
        .prepare(
          `INSERT INTO comments (id, post_id, parent_id, author_id, body_md, quote, prefix, suffix, pos_hint, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, post.id, parentId, me.id, body, anchor?.quote ?? null, anchor?.prefix ?? null, anchor?.suffix ?? null, anchor?.pos_hint ?? null, now),
      ...recipients.map((r) =>
        db
          .prepare("INSERT INTO comment_notifications (id, recipient_id, comment_id, created_at, origin) VALUES (?, ?, ?, ?, ?)")
          .bind(newId(), r.id, id, now, origin),
      ),
    ]);
    const comments = await listComments(db, post.id, me.id);
    return c.json({ comment: comments.find((x) => x.id === id) }, 201);
  })

  .patch("/comments/:id", async (c) => {
    const me = c.var.user!;
    const found = await commentWithPost(c.env.DB, c.req.param("id"));
    if (!found || !canRead(found.post, me) || found.comment.deleted_at) return c.json({ error: "not found" }, 404);
    if (found.comment.author_id !== me.id) return c.json({ error: "You can only edit your own comments." }, 403);
    const { body } = await c.req.json<{ body?: string }>().catch(() => ({ body: undefined }));
    const text = (body ?? "").trim();
    if (!text) return c.json({ error: "Write something first." }, 400);
    if (text.length > MAX_COMMENT) return c.json({ error: "That comment is too long." }, 400);
    const now = Date.now();
    await c.env.DB.prepare("UPDATE comments SET body_md = ?, edited_at = ? WHERE id = ?").bind(text, now, found.comment.id).run();
    return c.json({ body: text, edited_at: now });
  })

  /** Soft delete: the row stays so replies keep their thread. */
  .delete("/comments/:id", async (c) => {
    const me = c.var.user!;
    const found = await commentWithPost(c.env.DB, c.req.param("id"));
    if (!found || !canRead(found.post, me) || found.comment.deleted_at) return c.json({ error: "not found" }, 404);
    if (found.comment.author_id !== me.id) return c.json({ error: "You can only delete your own comments." }, 403);
    await c.env.DB.prepare("UPDATE comments SET body_md = '', deleted_at = ? WHERE id = ?").bind(Date.now(), found.comment.id).run();
    return c.json({ ok: true });
  })

  /** Toggle a reaction on a post or comment. Returns that target's new summary. */
  .post("/reactions", async (c) => {
    const me = c.var.user!;
    const db = c.env.DB;
    const b = await c.req.json<{ target_type?: string; target_id?: string; emoji?: string }>().catch(() => ({}) as Record<string, string>);
    if (!(REACTION_EMOJI as readonly string[]).includes(b.emoji ?? "")) return c.json({ error: "Unsupported reaction." }, 400);
    if (b.target_type !== "post" && b.target_type !== "comment") return c.json({ error: "Invalid target." }, 400);

    const post =
      b.target_type === "post"
        ? await getPost(db, b.target_id ?? "")
        : (await commentWithPost(db, b.target_id ?? ""))?.post ?? null;
    if (!post || !canRead(post, me)) return c.json({ error: "not found" }, 404);
    if (!canComment(post, me)) return c.json({ error: "Share the post before reacting." }, 400);

    const existing = await db
      .prepare("SELECT id FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ? AND emoji = ?")
      .bind(b.target_type, b.target_id, me.id, b.emoji)
      .first<{ id: string }>();
    if (existing) await db.prepare("DELETE FROM reactions WHERE id = ?").bind(existing.id).run();
    else {
      await db
        .prepare("INSERT INTO reactions (id, target_type, target_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(newId(), b.target_type, b.target_id, me.id, b.emoji, Date.now())
        .run();
    }
    const summary = (await reactionSummaries(db, b.target_type, [b.target_id!], me.id)).get(b.target_id!) ?? [];
    return c.json({ reactions: summary });
  });
