import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { call, signIn } from "./helpers";

type Summary = { id: string; title: string; excerpt: string; author: { username: string } };

let alice: string;
let bob: string;

async function userId(email: string) {
  return (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!.id;
}

async function seed(id: string, authorId: string, state: string, createdAt: number, bodyText = "Body text.") {
  await env.DB.prepare(
    `INSERT INTO posts (id, author_id, title, slug, body_json, body_text, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, authorId, `Title ${id}`, id, '{"type":"doc","content":[]}', bodyText, state, createdAt, createdAt)
    .run();
}

beforeEach(async () => {
  alice = await signIn("alice@example.com");
  bob = await signIn("bob@example.com");
  const a = await userId("alice@example.com");
  const b = await userId("bob@example.com");
  await seed("a-shared", a, "shared", 100);
  await seed("a-public", a, "public", 300);
  await seed("a-draft", a, "draft", 400);
  await seed("b-shared", b, "shared", 200);
  await seed("b-draft", b, "draft", 500);
});

const ids = async (res: Response) => (await res.json<{ posts: Summary[] }>()).posts.map((p) => p.id);

describe("feed", () => {
  it("lists both authors' shared and public posts, newest first, without drafts", async () => {
    expect(await ids(await call("/api/posts", { cookie: alice }))).toEqual(["a-public", "b-shared", "a-shared"]);
    expect(await ids(await call("/api/posts", { cookie: bob }))).toEqual(["a-public", "b-shared", "a-shared"]);
  });

  it("requires a session", async () => {
    expect((await call("/api/posts")).status).toBe(401);
  });

  it("includes the author and a first-paragraph excerpt", async () => {
    await env.DB.prepare("UPDATE posts SET body_text = ? WHERE id = 'b-shared'").bind("First para.\n\nSecond para.").run();
    const { posts } = await (await call("/api/posts", { cookie: alice })).json<{ posts: Summary[] }>();
    const post = posts.find((p) => p.id === "b-shared")!;
    expect(post.author.username).toBe("bob");
    expect(post.excerpt).toBe("First para.");
  });

  it("trims long excerpts at a word boundary", async () => {
    await env.DB.prepare("UPDATE posts SET body_text = ? WHERE id = 'b-shared'").bind("word ".repeat(100)).run();
    const { posts } = await (await call("/api/posts", { cookie: alice })).json<{ posts: Summary[] }>();
    const { excerpt } = posts.find((p) => p.id === "b-shared")!;
    expect(excerpt.endsWith("word…")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(241);
  });
});

describe("drafts", () => {
  it("lists only the signed-in author's drafts", async () => {
    expect(await ids(await call("/api/posts/drafts", { cookie: alice }))).toEqual(["a-draft"]);
    expect(await ids(await call("/api/posts/drafts", { cookie: bob }))).toEqual(["b-draft"]);
  });
});

describe("single post", () => {
  it("shows shared and public posts to both authors", async () => {
    for (const cookie of [alice, bob]) {
      expect((await call("/api/posts/a-shared", { cookie })).status).toBe(200);
      expect((await call("/api/posts/a-public", { cookie })).status).toBe(200);
    }
  });

  it("returns the body as JSON", async () => {
    const { post } = await (await call("/api/posts/a-shared", { cookie: alice })).json<{ post: { body_json: unknown } }>();
    expect(post.body_json).toEqual({ type: "doc", content: [] });
  });

  it("shows a draft to its author and 404s for the other author", async () => {
    expect((await call("/api/posts/a-draft", { cookie: alice })).status).toBe(200);
    expect((await call("/api/posts/a-draft", { cookie: bob })).status).toBe(404);
  });

  it("404s unknown posts and requires a session", async () => {
    expect((await call("/api/posts/nope", { cookie: alice })).status).toBe(404);
    expect((await call("/api/posts/a-public")).status).toBe(401);
  });
});
