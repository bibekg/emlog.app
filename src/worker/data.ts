import type { Context } from "hono";
import type { AppEnv, User } from "./types";

export type PostState = "draft" | "shared" | "public";

export type PostRow = {
  id: string;
  author_id: string;
  title: string;
  slug: string;
  body_json: string;
  body_md: string;
  body_text: string;
  state: PostState;
  rev: number;
  created_at: number;
  updated_at: number;
  shared_at: number | null;
  published_at: number | null;
  source: string;
};

export type Author = { id: string; username: string; display_name: string; avatar_image_id: string | null };

export const REACTION_EMOJI = ["❤️", "😂", "😮", "😢", "👏", "🔥"] as const;

export async function getPost(db: D1Database, id: string): Promise<PostRow | null> {
  return db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
}

export async function getAuthor(db: D1Database, id: string): Promise<Author | null> {
  return db.prepare("SELECT id, username, display_name, avatar_image_id FROM users WHERE id = ?").bind(id).first<Author>();
}

/** Drafts: author only. Shared: both authors. Public: anyone. */
export function canRead(post: Pick<PostRow, "state" | "author_id">, user: User | null): boolean {
  if (post.state === "public") return true;
  if (!user) return false;
  return post.state === "shared" || post.author_id === user.id;
}

/** Comments and reactions: both authors, once a post is Shared or Public. */
export function canComment(post: Pick<PostRow, "state" | "author_id">, user: User | null): boolean {
  return !!user && post.state !== "draft";
}

export type ReactionSummary = { emoji: string; count: number; mine: boolean; names: string[] };

/** Reaction counts per target id, in palette order. */
export async function reactionSummaries(
  db: D1Database,
  targetType: "post" | "comment",
  ids: string[],
  userId: string | null,
): Promise<Map<string, ReactionSummary[]>> {
  const out = new Map<string, ReactionSummary[]>();
  if (ids.length === 0) return out;
  const placeholders = ids.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT r.target_id, r.emoji, r.user_id, u.display_name FROM reactions r JOIN users u ON u.id = r.user_id
       WHERE r.target_type = ? AND r.target_id IN (${placeholders}) ORDER BY r.created_at`,
    )
    .bind(targetType, ...ids)
    .all<{ target_id: string; emoji: string; user_id: string; display_name: string }>();

  const order = (e: string) => {
    const i = (REACTION_EMOJI as readonly string[]).indexOf(e);
    return i === -1 ? 99 : i;
  };
  for (const r of results) {
    const list = out.get(r.target_id) ?? [];
    let s = list.find((x) => x.emoji === r.emoji);
    if (!s) list.push((s = { emoji: r.emoji, count: 0, mine: false, names: [] }));
    s.count++;
    s.names.push(r.display_name);
    if (r.user_id === userId) s.mine = true;
    out.set(r.target_id, list);
  }
  for (const list of out.values()) list.sort((a, b) => order(a.emoji) - order(b.emoji));
  return out;
}

/** Runs work after the response when possible (emails), or inline in tests. */
export async function afterResponse(c: Context<AppEnv>, work: Promise<unknown>): Promise<void> {
  const guarded = work.catch((err) => console.error("[background]", err));
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    await guarded;
  }
}

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "untitled"
  );
}

/** A slug unique among this author's posts. */
export async function uniqueSlug(db: D1Database, authorId: string, postId: string, title: string): Promise<string> {
  const base = slugify(title);
  let slug = base;
  for (let i = 2; ; i++) {
    const taken = await db
      .prepare("SELECT 1 FROM posts WHERE author_id = ? AND slug = ? AND id != ?")
      .bind(authorId, slug, postId)
      .first();
    if (!taken) return slug;
    slug = `${base}-${i}`;
  }
}

/** Escapes LIKE wildcards; use with ESCAPE '\'. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}
