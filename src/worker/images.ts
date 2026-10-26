import { Hono } from "hono";
import { newId } from "./crypto";
import { getPost } from "./data";
import type { AppEnv } from "./types";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * POST /api/images?post_id=&width=&height= with the image as the raw body.
 * The browser has already converted it (HEIC → JPEG, max 2400px, no EXIF).
 */
export const imageUploadRoutes = new Hono<AppEnv>().post("/", async (c) => {
  const me = c.var.user!;
  const type = (c.req.header("Content-Type") ?? "").split(";")[0].trim();
  if (!TYPES.has(type)) return c.json({ error: "Upload a JPEG, PNG or WebP image." }, 415);
  const postId = c.req.query("post_id") || null;
  if (postId) {
    const post = await getPost(c.env.DB, postId);
    if (!post || post.author_id !== me.id) return c.json({ error: "not found" }, 404);
  }
  const body = await c.req.arrayBuffer();
  if (body.byteLength === 0) return c.json({ error: "Empty image." }, 400);
  if (body.byteLength > MAX_IMAGE_BYTES) return c.json({ error: "That image is too large." }, 413);

  const id = newId();
  const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  const key = `images/${id}.${ext}`;
  const width = Number(c.req.query("width")) || null;
  const height = Number(c.req.query("height")) || null;
  await c.env.IMAGES.put(key, body, { httpMetadata: { contentType: type } });
  await c.env.DB.prepare(
    "INSERT INTO images (id, post_id, uploader_id, r2_key, content_type, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, postId, me.id, key, type, width, height, Date.now())
    .run();
  return c.json({ id, url: `/img/${id}`, width, height }, 201);
});

/**
 * GET /img/<id> — permanent image URLs backed by R2.
 * Images in public posts and avatars are cacheable by anyone; others need a
 * session and the same visibility as their post (drafts: author only).
 */
export const imageRoutes = new Hono<AppEnv>().get("/:id", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT i.r2_key, i.uploader_id, p.state, p.author_id,
       EXISTS (SELECT 1 FROM users u WHERE u.avatar_image_id = i.id) AS is_avatar
     FROM images i LEFT JOIN posts p ON p.id = i.post_id
     WHERE i.id = ?`,
  )
    .bind(c.req.param("id"))
    .first<{ r2_key: string; uploader_id: string | null; state: string | null; author_id: string | null; is_avatar: number }>();
  if (!row) return c.notFound();

  const isPublic = row.state === "public" || row.is_avatar === 1;
  if (!isPublic) {
    const user = c.var.user;
    const canSee =
      user &&
      (row.state === "shared" ||
        (row.state === "draft" && row.author_id === user.id) ||
        // Not attached to a post yet: the uploader (seeded images have no uploader).
        (row.state === null && (row.uploader_id === user.id || row.uploader_id === null)));
    if (!canSee) return c.notFound();
  }

  const object = await c.env.IMAGES.get(row.r2_key);
  if (!object) return c.notFound();

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", isPublic ? "public, max-age=31536000, immutable" : "private, max-age=3600");
  return new Response(object.body, { headers });
});
