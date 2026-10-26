import { Hono } from "hono";
import { imageIds, toMarkdown } from "../shared/content";
import type { Author, PostRow } from "./data";
import type { AppEnv } from "./types";

const enc = new TextEncoder();

function frontMatter(post: PostRow, author: Author): string {
  const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);
  const fields: Record<string, string | null> = {
    title: post.title,
    author: author.display_name,
    username: author.username,
    state: post.state,
    created: iso(post.created_at),
    updated: iso(post.updated_at),
    shared: iso(post.shared_at),
    published: iso(post.published_at),
  };
  // JSON strings are valid YAML scalars, which handles quoting and escaping.
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n\n`;
}

/** Files for one post: `${dir}post.md` and `${dir}images/<id>.jpg`. */
export async function postZip(env: Env, post: PostRow, author: Author, dir: string): Promise<Record<string, Uint8Array>> {
  const doc = JSON.parse(post.body_json);
  const files: Record<string, Uint8Array> = {};
  const title = post.title ? `# ${post.title}\n\n` : "";
  files[`${dir}post.md`] = enc.encode(frontMatter(post, author) + title + toMarkdown(doc, (id) => `images/${id}.jpg`));
  for (const id of imageIds(doc)) {
    const row = await env.DB.prepare("SELECT r2_key FROM images WHERE id = ?").bind(id).first<{ r2_key: string }>();
    const obj = row && (await env.IMAGES.get(row.r2_key));
    if (obj) files[`${dir}images/${id}.jpg`] = new Uint8Array(await obj.arrayBuffer());
  }
  return files;
}

/** Full backup of everything the signed-in author can see: posts, images, comments, reactions. */
export const exportRoutes = new Hono<AppEnv>().get("/archive", async (c) => {
  const me = c.var.user!;
  const db = c.env.DB;
  const { results: posts } = await db
    .prepare("SELECT * FROM posts WHERE state != 'draft' OR author_id = ? ORDER BY created_at")
    .bind(me.id)
    .all<PostRow>();
  const { results: users } = await db
    .prepare("SELECT id, username, display_name, avatar_image_id FROM users")
    .all<Author>();
  const byId = new Map(users.map((u) => [u.id, u]));
  const ids = posts.map((p) => p.id);
  const inList = ids.map(() => "?").join(",") || "NULL";
  const { results: comments } = await db
    .prepare(`SELECT * FROM comments WHERE post_id IN (${inList}) ORDER BY created_at`)
    .bind(...ids)
    .all<Record<string, unknown>>();
  const commentIds = comments.map((cm) => cm.id as string);
  const { results: reactions } = await db
    .prepare(
      `SELECT * FROM reactions WHERE (target_type = 'post' AND target_id IN (${inList}))
       OR (target_type = 'comment' AND target_id IN (${commentIds.map(() => "?").join(",") || "NULL"}))`,
    )
    .bind(...ids, ...commentIds)
    .all<Record<string, unknown>>();

  const files: Record<string, Uint8Array> = {};
  for (const post of posts) {
    const author = byId.get(post.author_id)!;
    const dir = `emlog/posts/${author.username}/${post.slug}/`;
    Object.assign(files, await postZip(c.env, post, author, dir));
    const own = comments.filter((cm) => cm.post_id === post.id);
    if (own.length) files[`${dir}comments.json`] = enc.encode(JSON.stringify(own, null, 2));
  }
  files["emlog/data.json"] = enc.encode(
    JSON.stringify({ exported_at: new Date().toISOString(), users, posts, comments, reactions }, null, 2),
  );

  const { zipSync } = await import("fflate");
  const zip = zipSync(files, { level: 0 });
  const date = new Date().toISOString().slice(0, 10);
  return new Response(zip, {
    headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="emlog-${date}.zip"` },
  });
});
