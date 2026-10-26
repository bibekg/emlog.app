import type { Anchor, DocNode } from "../shared/content";

export type { DocNode };

export type User = {
  id: string;
  email: string;
  username: string;
  display_name: string;
  avatar_image_id: string | null;
};

export type Author = { id: string; username: string; display_name: string; avatar_image_id: string | null };
export type PostState = "draft" | "shared" | "public";
export type Reaction = { emoji: string; count: number; mine: boolean; names: string[] };

export type PostSummary = {
  id: string;
  title: string;
  slug: string;
  state: PostState;
  excerpt: string;
  created_at: number;
  updated_at: number;
  shared_at: number | null;
  published_at: number | null;
  comment_count: number;
  unread: boolean;
  author: Author;
};

export type Post = {
  id: string;
  title: string;
  slug: string;
  state: PostState;
  rev: number;
  body_json: DocNode;
  body_text: string;
  created_at: number;
  updated_at: number;
  shared_at: number | null;
  published_at: number | null;
  author: Author;
  reactions: Reaction[];
  can_edit: boolean;
  can_comment: boolean;
};

export type Comment = {
  id: string;
  parent_id: string | null;
  body: string;
  deleted: boolean;
  anchor: Anchor | null;
  created_at: number;
  edited_at: number | null;
  author: Author;
  reactions: Reaction[];
  mine: boolean;
};

export type SearchResults = {
  q: string;
  posts: { id: string; title: string; state: PostState; author: string; snippet: string }[];
  comments: { id: string; thread_id: string; post_id: string; post_title: string; author: string; snippet: string }[];
};

export type OutboxEmail = { id: string; to_addr: string; subject: string; html: string; text: string; created_at: number };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("You're offline, or the server can't be reached.", 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data);
  return data as T;
}

export const api = {
  me: () => request<{ user: User }>("GET", "/me"),
  updateMe: (patch: { display_name?: string; avatar_image_id?: string | null }) => request<{ user: User }>("PATCH", "/me", patch),

  requestLink: (email: string) => request<{ ok: true }>("POST", "/auth/request", { email }),
  verify: (token: string) => request<{ user: User }>("POST", "/auth/verify", { token }),
  verifyCode: (email: string, code: string) => request<{ user: User }>("POST", "/auth/verify-code", { email, code }),
  logout: () => request<{ ok: true }>("POST", "/auth/logout"),
  devInfo: () => request<{ enabled: boolean; users?: { email: string; display_name: string }[] }>("GET", "/auth/dev"),
  devLogin: (email: string) => request<{ user: User }>("POST", "/auth/dev-login", { email }),

  feed: () => request<{ posts: PostSummary[] }>("GET", "/posts"),
  drafts: () => request<{ posts: PostSummary[] }>("GET", "/posts/drafts"),
  post: (id: string) => request<{ post: Post }>("GET", `/posts/${encodeURIComponent(id)}`),
  createPost: () => request<{ id: string }>("POST", "/posts"),
  savePost: (id: string, body: { title: string; body_json: DocNode; rev: number }) =>
    request<{ rev: number; updated_at: number; slug: string }>("PUT", `/posts/${encodeURIComponent(id)}`, body),
  setState: (id: string, state: PostState) =>
    request<{ state: PostState; shared_at: number | null; published_at: number | null; slug: string }>(
      "POST",
      `/posts/${encodeURIComponent(id)}/state`,
      { state },
    ),
  deletePost: (id: string) => request<{ ok: true }>("DELETE", `/posts/${encodeURIComponent(id)}`),
  markdown: async (id: string) => {
    const res = await fetch(`/api/posts/${encodeURIComponent(id)}/markdown`, { credentials: "same-origin" });
    if (!res.ok) throw new ApiError("Couldn't get the Markdown.", res.status);
    return res.text();
  },

  comments: (postId: string) => request<{ comments: Comment[] }>("GET", `/posts/${encodeURIComponent(postId)}/comments`),
  addComment: (postId: string, body: { body: string; parent_id?: string; anchor?: Anchor }) =>
    request<{ comment: Comment }>("POST", `/posts/${encodeURIComponent(postId)}/comments`, body),
  editComment: (id: string, body: string) => request<{ body: string; edited_at: number }>("PATCH", `/comments/${id}`, { body }),
  deleteComment: (id: string) => request<{ ok: true }>("DELETE", `/comments/${id}`),
  react: (target_type: "post" | "comment", target_id: string, emoji: string) =>
    request<{ reactions: Reaction[] }>("POST", "/reactions", { target_type, target_id, emoji }),

  search: (q: string) => request<SearchResults>("GET", `/search?q=${encodeURIComponent(q)}`),

  outbox: () => request<{ emails: OutboxEmail[] }>("GET", "/dev/outbox"),
  clearOutbox: () => request<{ ok: true }>("DELETE", "/dev/outbox"),
  runDigest: () => request<{ sent: number; pending: number }>("POST", "/dev/digest"),
};

export const REACTIONS = ["❤️", "😂", "😮", "😢", "👏", "🔥"];
