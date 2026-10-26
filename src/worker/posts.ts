import { Hono } from "hono";
import { excerpt, imageIds, toMarkdown, toPlainText, type DocNode } from "../shared/content";
import { newId } from "./crypto";
import {
  afterResponse,
  canComment,
  canRead,
  getAuthor,
  getPost,
  reactionSummaries,
  uniqueSlug,
  type PostRow,
  type PostState,
} from "./data";
import { postZip } from "./export";
import { notifyPublished, notifyShared } from "./notify";
import { requestOrigin } from "./origin";
import type { AppEnv } from "./types";

const MAX_BODY_BYTES = 1_000_000;

type SummaryRow = Omit<PostRow, "body_json" | "body_md"> & {
  username: string;
  display_name: string;
  avatar_image_id: string | null;
  comment_count: number;
  last_read_at: number | null;
};

const SUMMARY_SQL = `SELECT p.id, p.author_id, p.title, p.slug, p.body_text, p.state, p.rev, p.created_at, p.updated_at,
    p.shared_at, p.published_at, p.source, u.username, u.display_name, u.avatar_image_id,
    (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id AND c.deleted_at IS NULL) AS comment_count,
    rs.last_read_at
  FROM posts p JOIN users u ON u.id = p.author_id
  LEFT JOIN read_state rs ON rs.post_id = p.id AND rs.user_id = ?1`;

function summary(r: SummaryRow, userId: string) {
  return {
    id: r.id,
    title: r.title,
    slug: r.slug,
    state: r.state,
    excerpt: excerpt(r.body_text),
    created_at: r.created_at,
    updated_at: r.updated_at,
    shared_at: r.shared_at,
    published_at: r.published_at,
    comment_count: r.comment_count,
    // Unread: someone else's post you haven't opened yet.
    unread: r.author_id !== userId && r.last_read_at === null,
    author: { id: r.author_id, username: r.username, display_name: r.display_name, avatar_image_id: r.avatar_image_id },
  };
}

function isDoc(v: unknown): v is DocNode {
  return !!v && typeof v === "object" && (v as DocNode).type === "doc" && Array.isArray((v as DocNode).content ?? []);
}

/** Post routes. Mounted behind requireUser, so c.var.user is always set. */
export const postRoutes = new Hono<AppEnv>()
  /** Home feed: both authors' Shared and Public posts, newest first. */
  .get("/", async (c) => {
    const me = c.var.user!.id;
    const { results } = await c.env.DB.prepare(
      `${SUMMARY_SQL} WHERE p.state IN ('shared', 'public') ORDER BY COALESCE(p.shared_at, p.created_at) DESC`,
    )
      .bind(me)
      .all<SummaryRow>();
    return c.json({ posts: results.map((r) => summary(r, me)) });
  })

  /** The signed-in author's drafts, most recently edited first. */
  .get("/drafts", async (c) => {
    const me = c.var.user!.id;
    const { results } = await c.env.DB.prepare(
      `${SUMMARY_SQL} WHERE p.state = 'draft' AND p.author_id = ?1 ORDER BY p.updated_at DESC`,
    )
      .bind(me)
      .all<SummaryRow>();
    return c.json({ posts: results.map((r) => summary(r, me)) });
  })

  /** Start a new draft. */
  .post("/", async (c) => {
    const me = c.var.user!;
    const now = Date.now();
    const id = newId();
    await c.env.DB.prepare(
      `INSERT INTO posts (id, author_id, title, slug, state, created_at, updated_at) VALUES (?, ?, '', ?, 'draft', ?, ?)`,
    )
      .bind(id, me.id, `draft-${id.toLowerCase()}`, now, now)
      .run();
    return c.json({ id }, 201);
  })

  /** One post. Drafts are visible to their author only; others get a 404, not a 403. Marks it read. */
  .get("/:id", async (c) => {
    const me = c.var.user!;
    const post = await getPost(c.env.DB, c.req.param("id"));
    if (!post || !canRead(post, me)) return c.json({ error: "not found" }, 404);
    const author = await getAuthor(c.env.DB, post.author_id);
    const reactions = (await reactionSummaries(c.env.DB, "post", [post.id], me.id)).get(post.id) ?? [];

    if (post.author_id !== me.id) {
      await c.env.DB.prepare(
        `INSERT INTO read_state (user_id, post_id, last_read_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id, post_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
      )
        .bind(me.id, post.id, Date.now())
        .run();
    }
    return c.json({
      post: {
        id: post.id,
        title: post.title,
        slug: post.slug,
        state: post.state,
        rev: post.rev,
        body_json: JSON.parse(post.body_json),
        body_text: post.body_text,
        created_at: post.created_at,
        updated_at: post.updated_at,
        shared_at: post.shared_at,
        published_at: post.published_at,
        author,
        reactions,
        can_edit: post.author_id === me.id,
        can_comment: canComment(post, me),
      },
    });
  })

  /**
   * Autosave. The client sends the rev it last saw; if the server's copy is newer
   * (edited on another device) the save is refused with 409 and the current version,
   * and the author picks which to keep.
   */
  .put("/:id", async (c) => {
    const me = c.var.user!;
    const db = c.env.DB;
    const post = await getPost(db, c.req.param("id"));
    if (!post || post.author_id !== me.id) return c.json({ error: "not found" }, 404);

    const raw = await c.req.text();
    if (raw.length > MAX_BODY_BYTES) return c.json({ error: "This post is too large to save." }, 413);
    let body: { title?: unknown; body_json?: unknown; rev?: unknown };
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: "Invalid JSON." }, 400);
    }
    if (typeof body.title !== "string" || !isDoc(body.body_json) || typeof body.rev !== "number") {
      return c.json({ error: "Expected { title, body_json, rev }." }, 400);
    }
    if (body.rev !== post.rev) {
      return c.json(
        {
          error: "conflict",
          current: { title: post.title, body_json: JSON.parse(post.body_json), rev: post.rev, updated_at: post.updated_at },
        },
        409,
      );
    }

    const title = body.title.slice(0, 300);
    const doc = body.body_json;
    const now = Date.now();
    // Permalinks stay put once a post has been public.
    const slug = post.published_at ? post.slug : await uniqueSlug(db, me.id, post.id, title);
    const ids = imageIds(doc);

    const updated = await db
      .prepare(
        `UPDATE posts SET title = ?, slug = ?, body_json = ?, body_md = ?, body_text = ?, rev = rev + 1, updated_at = ?
         WHERE id = ? AND rev = ? RETURNING rev`,
      )
      .bind(title, slug, JSON.stringify(doc), toMarkdown(doc), toPlainText(doc), now, post.id, post.rev)
      .first<{ rev: number }>();
    if (!updated) return c.json({ error: "conflict" }, 409);

    if (ids.length) {
      await db
        .prepare(
          `UPDATE images SET post_id = ? WHERE id IN (${ids.map(() => "?").join(",")})
           AND uploader_id = ? AND (post_id IS NULL OR post_id = ?)`,
        )
        .bind(post.id, ...ids, me.id, post.id)
        .run();
    }
    return c.json({ rev: updated.rev, updated_at: now, slug });
  })

  /** Move between Draft, Shared and Public. Emails go out the first time a post is shared or published. */
  .post("/:id/state", async (c) => {
    const me = c.var.user!;
    const db = c.env.DB;
    const post = await getPost(db, c.req.param("id"));
    if (!post || post.author_id !== me.id) return c.json({ error: "not found" }, 404);
    const { state } = await c.req.json<{ state?: PostState }>().catch(() => ({ state: undefined }));
    if (state !== "draft" && state !== "shared" && state !== "public") return c.json({ error: "Invalid state." }, 400);
    if (state === "public" && !post.title.trim()) return c.json({ error: "Give the post a title before publishing it." }, 400);

    const now = Date.now();
    const firstShare = state !== "draft" && post.shared_at === null;
    const firstPublish = state === "public" && post.published_at === null;
    const slug = state === "public" && !post.published_at ? await uniqueSlug(db, me.id, post.id, post.title) : post.slug;
    await db
      .prepare(
        `UPDATE posts SET state = ?, slug = ?, shared_at = COALESCE(shared_at, ?), published_at = COALESCE(published_at, ?) WHERE id = ?`,
      )
      .bind(state, slug, state !== "draft" ? now : null, state === "public" ? now : null, post.id)
      .run();

    const fresh = (await getPost(db, post.id))!;
    const origin = requestOrigin(c);
    if (firstShare) await afterResponse(c, notifyShared(c.env, fresh, me, origin));
    if (firstPublish) await afterResponse(c, notifyPublished(c.env, fresh, me, origin));
    return c.json({ state, shared_at: fresh.shared_at, published_at: fresh.published_at, slug: fresh.slug });
  })

  /** Delete a draft (never-shared posts only, so nothing anyone else has seen disappears). */
  .delete("/:id", async (c) => {
    const me = c.var.user!;
    const db = c.env.DB;
    const post = await getPost(db, c.req.param("id"));
    if (!post || post.author_id !== me.id) return c.json({ error: "not found" }, 404);
    if (post.state !== "draft" || post.shared_at !== null) {
      return c.json({ error: "Only drafts that were never shared can be deleted." }, 400);
    }
    await db.batch([
      db.prepare("UPDATE images SET post_id = NULL WHERE post_id = ?").bind(post.id),
      db.prepare("DELETE FROM posts WHERE id = ?").bind(post.id),
    ]);
    return c.json({ ok: true });
  })

  /** "Copy as Markdown": absolute image URLs so it works pasted anywhere. */
  .get("/:id/markdown", async (c) => {
    const post = await getPost(c.env.DB, c.req.param("id"));
    if (!post || !canRead(post, c.var.user)) return c.json({ error: "not found" }, 404);
    const origin = requestOrigin(c);
    const md = toMarkdown(JSON.parse(post.body_json), (id) => `${origin}/img/${id}`);
    return c.text(post.title ? `# ${post.title}\n\n${md}` : md);
  })

  /** Zip of post.md plus images/, linked by relative paths. */
  .get("/:id/export", async (c) => {
    const post = await getPost(c.env.DB, c.req.param("id"));
    if (!post || !canRead(post, c.var.user)) return c.json({ error: "not found" }, 404);
    const author = (await getAuthor(c.env.DB, post.author_id))!;
    const files = await postZip(c.env, post, author, "");
    const { zipSync } = await import("fflate");
    const zip = zipSync(files, { level: 0 });
    return new Response(zip, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${post.slug || "post"}.zip"`,
      },
    });
  });
