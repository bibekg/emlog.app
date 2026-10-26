import { env } from "cloudflare:test";
import { unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeAnchor, toPlainText, type DocNode } from "../src/shared/content";
import { DIGEST_QUIET_MS, runDigest } from "../src/worker/notify";
import { call, ORIGIN, postJson, signIn } from "./helpers";

const doc = (...paras: string[]): DocNode => ({
  type: "doc",
  content: paras.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

const json = <T = any>(res: Response) => res.json<T>();
const put = (path: string, body: unknown, cookie: string) =>
  call(path, { method: "PUT", body: JSON.stringify(body), cookie });
const del = (path: string, cookie: string) => call(path, { method: "DELETE", cookie });

async function outbox() {
  const { results } = await env.DB.prepare("SELECT to_addr, subject, html, text FROM dev_outbox ORDER BY created_at").all<{
    to_addr: string; subject: string; html: string; text: string;
  }>();
  return results;
}

let alice: string;
let bob: string;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  alice = await signIn("alice@example.com");
  bob = await signIn("bob@example.com");
  await env.DB.prepare("DELETE FROM dev_outbox").run();
  return () => vi.restoreAllMocks();
});

async function newPost(cookie: string, title: string, body: DocNode, state?: "shared" | "public") {
  const { id } = await json<{ id: string }>(await postJson("/api/posts", {}, cookie));
  const saved = await put(`/api/posts/${id}`, { title, body_json: body, rev: 1 }, cookie);
  expect(saved.status).toBe(200);
  if (state) expect((await postJson(`/api/posts/${id}/state`, { state }, cookie)).status).toBe(200);
  return id;
}

describe("writing", () => {
  it("creates a draft, saves it, and derives markdown and plain text", async () => {
    const id = await newPost(alice, "Hello world", doc("First para.", "Second **para**."));
    const row = await env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<any>();
    expect(row).toMatchObject({ title: "Hello world", slug: "hello-world", state: "draft", rev: 2 });
    expect(row.body_text).toBe("First para.\nSecond **para**.");
    expect(row.body_md).toBe("First para.\n\nSecond \\*\\*para\\*\\*.\n");
    const { posts } = await json(await call("/api/posts/drafts", { cookie: alice }));
    expect(posts.map((p: any) => p.id)).toEqual([id]);
  });

  it("rejects a stale save with the current version", async () => {
    const id = await newPost(alice, "T", doc("one"));
    const stale = await put(`/api/posts/${id}`, { title: "T", body_json: doc("from old tab"), rev: 1 }, alice);
    expect(stale.status).toBe(409);
    const body = await json(stale);
    expect(body.current.rev).toBe(2);
    expect(body.current.body_json).toEqual(doc("one"));
    // Keeping mine = saving again against the current rev.
    expect((await put(`/api/posts/${id}`, { title: "T", body_json: doc("mine"), rev: 2 }, alice)).status).toBe(200);
  });

  it("only lets the author save, and keeps slugs unique per author", async () => {
    const a = await newPost(alice, "Same title", doc("x"));
    const b = await newPost(alice, "Same title", doc("y"));
    const slugs = await env.DB.prepare("SELECT slug FROM posts WHERE id IN (?, ?) ORDER BY created_at").bind(a, b).all<{ slug: string }>();
    expect(slugs.results.map((r) => r.slug).sort()).toEqual(["same-title", "same-title-2"]);
    expect((await put(`/api/posts/${a}`, { title: "x", body_json: doc("x"), rev: 2 }, bob)).status).toBe(404);
  });

  it("deletes never-shared drafts only", async () => {
    const draft = await newPost(alice, "Draft", doc("x"));
    const shared = await newPost(alice, "Shared", doc("x"), "shared");
    expect((await del(`/api/posts/${shared}`, alice)).status).toBe(400);
    expect((await del(`/api/posts/${draft}`, bob)).status).toBe(404);
    expect((await del(`/api/posts/${draft}`, alice)).status).toBe(200);
  });
});

describe("sharing and publishing", () => {
  it("emails the partner once on first share and shows the post in their feed", async () => {
    const id = await newPost(alice, "Market day", doc("The peach guy is back.", "More later."), "shared");
    const mail = await outbox();
    expect(mail).toHaveLength(1);
    expect(mail[0].to_addr).toBe("bob@example.com");
    expect(mail[0].subject).toContain("Market day");
    expect(mail[0].text).toContain("The peach guy is back.");
    expect(mail[0].text).toContain(`${ORIGIN}/app/posts/${id}`);

    const { posts } = await json(await call("/api/posts", { cookie: bob }));
    expect(posts[0]).toMatchObject({ id, unread: true });
    await call(`/api/posts/${id}`, { cookie: bob });
    expect((await json(await call("/api/posts", { cookie: bob }))).posts[0].unread).toBe(false);

    // Back to draft and shared again: no second email.
    await postJson(`/api/posts/${id}/state`, { state: "draft" }, alice);
    expect((await call(`/api/posts/${id}`, { cookie: bob })).status).toBe(404);
    await postJson(`/api/posts/${id}/state`, { state: "shared" }, alice);
    expect(await outbox()).toHaveLength(1);
  });

  it("emails confirmed subscribers the full post on first publish, with unsubscribe links", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO subscribers (id, email, status, unsubscribe_token, created_at) VALUES ('s1', 'reader@example.com', 'confirmed', 'tok1', 0)"),
      env.DB.prepare("INSERT INTO subscribers (id, email, status, unsubscribe_token, created_at) VALUES ('s2', 'pending@example.com', 'pending', 'tok2', 0)"),
    ]);
    const id = await newPost(alice, "Going public", doc("Hello, internet."));
    expect((await postJson(`/api/posts/${id}/state`, { state: "public" }, alice)).status).toBe(200);
    const mail = await outbox();
    expect(mail.map((m) => m.to_addr).sort()).toEqual(["bob@example.com", "reader@example.com"]);
    const sub = mail.find((m) => m.to_addr === "reader@example.com")!;
    expect(sub.html).toContain("Hello, internet.");
    expect(sub.html).toContain("/unsubscribe?token=tok1");

    const page = await call("/posts/alice/going-public");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<meta property="og:title" content="Going public">');
    expect(html).toContain("Hello, internet.");
    expect(await (await call("/")).text()).toContain("Going public");

    // Unpublish: gone from the public site.
    await postJson(`/api/posts/${id}/state`, { state: "shared" }, alice);
    expect((await call("/posts/alice/going-public")).status).toBe(404);
  });

  it("requires a title to publish", async () => {
    const id = await newPost(alice, "", doc("x"));
    expect((await postJson(`/api/posts/${id}/state`, { state: "public" }, alice)).status).toBe(400);
  });
});

describe("comments and reactions", () => {
  let postId: string;
  const text = "The season is late this year. I bought peaches and rye.";

  beforeEach(async () => {
    postId = await newPost(alice, "Market", doc(text), "shared");
  });

  it("anchors a comment to a passage and threads replies", async () => {
    const anchor = makeAnchor(text, text.indexOf("peaches"), text.indexOf("peaches") + 7)!;
    const res = await postJson(`/api/posts/${postId}/comments`, { body: "Which kind?", anchor }, bob);
    expect(res.status).toBe(201);
    const { comment } = await json(res);
    expect(comment.anchor).toEqual(anchor);
    expect(anchor.prefix).toBe(text.slice(text.indexOf("peaches") - 32, text.indexOf("peaches")));

    const reply = await json(await postJson(`/api/posts/${postId}/comments`, { body: "Yellow ones", parent_id: comment.id }, alice));
    // Replying to a reply joins the same thread.
    const nested = await json(await postJson(`/api/posts/${postId}/comments`, { body: "Nice", parent_id: reply.comment.id }, bob));
    expect(nested.comment.parent_id).toBe(comment.id);

    const { comments } = await json(await call(`/api/posts/${postId}/comments`, { cookie: alice }));
    expect(comments.map((x: any) => x.body)).toEqual(["Which kind?", "Yellow ones", "Nice"]);
  });

  it("rejects comments on drafts and on text that no longer exists", async () => {
    const draft = await newPost(alice, "Draft", doc("secret"));
    expect((await postJson(`/api/posts/${draft}/comments`, { body: "hi" }, alice)).status).toBe(400);
    expect((await postJson(`/api/posts/${draft}/comments`, { body: "hi" }, bob)).status).toBe(404);
    const stale = { quote: "not in the post", prefix: "", suffix: "", pos_hint: 0 };
    expect((await postJson(`/api/posts/${postId}/comments`, { body: "?", anchor: stale }, bob)).status).toBe(409);
  });

  it("lets authors edit and delete only their own comments", async () => {
    const { comment } = await json(await postJson(`/api/posts/${postId}/comments`, { body: "first" }, bob));
    expect((await call(`/api/comments/${comment.id}`, { method: "PATCH", body: JSON.stringify({ body: "x" }), cookie: alice })).status).toBe(403);
    const edited = await call(`/api/comments/${comment.id}`, { method: "PATCH", body: JSON.stringify({ body: "edited" }), cookie: bob });
    expect((await json(edited)).edited_at).toBeTruthy();
    expect((await del(`/api/comments/${comment.id}`, alice)).status).toBe(403);
    expect((await del(`/api/comments/${comment.id}`, bob)).status).toBe(200);
    expect((await json(await call(`/api/posts/${postId}/comments`, { cookie: bob }))).comments).toEqual([]);
  });

  it("keeps a deleted comment's place when it has replies", async () => {
    const { comment } = await json(await postJson(`/api/posts/${postId}/comments`, { body: "root" }, bob));
    await postJson(`/api/posts/${postId}/comments`, { body: "reply", parent_id: comment.id }, alice);
    await del(`/api/comments/${comment.id}`, bob);
    const { comments } = await json(await call(`/api/posts/${postId}/comments`, { cookie: alice }));
    expect(comments.map((x: any) => [x.body, x.deleted])).toEqual([["", true], ["reply", false]]);
  });

  it("toggles reactions on posts and comments", async () => {
    const react = (body: object, cookie: string) => postJson("/api/reactions", body, cookie);
    let res = await json(await react({ target_type: "post", target_id: postId, emoji: "❤️" }, bob));
    expect(res.reactions).toEqual([{ emoji: "❤️", count: 1, mine: true, names: ["bob"] }]);
    res = await json(await react({ target_type: "post", target_id: postId, emoji: "❤️" }, alice));
    expect(res.reactions[0]).toMatchObject({ count: 2, mine: true });
    res = await json(await react({ target_type: "post", target_id: postId, emoji: "❤️" }, alice));
    expect(res.reactions[0]).toMatchObject({ count: 1, mine: false });
    expect((await react({ target_type: "post", target_id: postId, emoji: "💩" }, alice)).status).toBe(400);

    const { comment } = await json(await postJson(`/api/posts/${postId}/comments`, { body: "c" }, bob));
    res = await json(await react({ target_type: "comment", target_id: comment.id, emoji: "😂" }, alice));
    expect(res.reactions[0]).toMatchObject({ emoji: "😂", count: 1 });
    const { post } = await json(await call(`/api/posts/${postId}`, { cookie: alice }));
    expect(post.reactions[0]).toMatchObject({ emoji: "❤️", count: 1 });
  });
});

describe("comment digest", () => {
  it("waits for 30 quiet minutes, then sends one email per recipient", async () => {
    const postId = await newPost(alice, "Market", doc("Peaches and rye."), "shared");
    await env.DB.prepare("DELETE FROM dev_outbox").run();
    await postJson(`/api/posts/${postId}/comments`, { body: "Love this" }, bob);
    await postJson(`/api/posts/${postId}/comments`, { body: "And this", anchor: makeAnchor("Peaches and rye.", 0, 7) }, bob);

    expect(await runDigest(env)).toBe(0); // too soon
    const later = Date.now() + DIGEST_QUIET_MS + 1000;
    expect(await runDigest(env, { now: later })).toBe(1);
    const mail = await outbox();
    expect(mail).toHaveLength(1);
    expect(mail[0].to_addr).toBe("alice@example.com");
    expect(mail[0].subject).toBe("2 new comments on emlog");
    expect(mail[0].text).toContain("“Peaches”");
    expect(await runDigest(env, { now: later + 1 })).toBe(0); // already sent
  });

  it("skips comments that were deleted before the digest went out", async () => {
    const postId = await newPost(alice, "Market", doc("x"), "shared");
    await env.DB.prepare("DELETE FROM dev_outbox").run();
    const { comment } = await json(await postJson(`/api/posts/${postId}/comments`, { body: "oops" }, bob));
    await del(`/api/comments/${comment.id}`, bob);
    expect(await runDigest(env, { force: true })).toBe(0);
    expect(await outbox()).toHaveLength(0);
  });
});

describe("search", () => {
  it("finds visible posts and comments, never someone else's drafts", async () => {
    const shared = await newPost(alice, "Peach season", doc("All about stone fruit."), "shared");
    await newPost(alice, "Secret peach plans", doc("draft"));
    await postJson(`/api/posts/${shared}/comments`, { body: "Peaches are the best fruit" }, bob);

    const mine = await json(await call("/api/search?q=peach", { cookie: alice }));
    expect(mine.posts.map((p: any) => p.title).sort()).toEqual(["Peach season", "Secret peach plans"]);
    const theirs = await json(await call("/api/search?q=peach", { cookie: bob }));
    expect(theirs.posts.map((p: any) => p.title)).toEqual(["Peach season"]);
    expect(theirs.comments[0]).toMatchObject({ post_id: shared, snippet: "Peaches are the best fruit" });
  });

  it("treats % and _ literally", async () => {
    await newPost(alice, "Discounts", doc("50% off"), "shared");
    expect((await json(await call("/api/search?q=0%25", { cookie: bob }))).posts).toHaveLength(1);
    expect((await json(await call("/api/search?q=__", { cookie: bob }))).posts).toHaveLength(0);
  });
});

describe("export", () => {
  it("zips post.md with front matter and images", async () => {
    await env.IMAGES.put("images/i1.jpg", new Uint8Array([1, 2, 3]));
    const body: DocNode = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Look:" }] }, { type: "image", attrs: { id: "i1", alt: "x", caption: "" } }] };
    const id = await newPost(alice, "With image", body);
    await env.DB.prepare("INSERT INTO images (id, post_id, uploader_id, r2_key, created_at) VALUES ('i1', ?, (SELECT id FROM users WHERE email='alice@example.com'), 'images/i1.jpg', 0)").bind(id).run();

    const res = await call(`/api/posts/${id}/export`, { cookie: alice });
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const md = new TextDecoder().decode(files["post.md"]);
    expect(md).toMatch(/^---\ntitle: "With image"\nauthor: "alice"/);
    expect(md).toContain("![x](images/i1.jpg)");
    expect([...files["images/i1.jpg"]]).toEqual([1, 2, 3]);

    const copied = await (await call(`/api/posts/${id}/markdown`, { cookie: alice })).text();
    expect(copied).toContain(`![x](${ORIGIN}/img/i1)`);
  });

  it("builds a full archive of what the author can see", async () => {
    const shared = await newPost(bob, "Bob shared", doc("hi"), "shared");
    await newPost(bob, "Bob draft", doc("secret"));
    await postJson(`/api/posts/${shared}/comments`, { body: "nice" }, alice);
    const files = unzipSync(new Uint8Array(await (await call("/api/export/archive", { cookie: alice })).arrayBuffer()));
    const names = Object.keys(files);
    expect(names).toContain("emlog/posts/bob/bob-shared/post.md");
    expect(names).toContain("emlog/posts/bob/bob-shared/comments.json");
    expect(names.some((n) => n.includes("bob-draft"))).toBe(false);
    const data = JSON.parse(new TextDecoder().decode(files["emlog/data.json"]));
    expect(data.comments).toHaveLength(1);
  });
});

describe("subscribing", () => {
  const form = (path: string, fields: Record<string, string>) =>
    call(path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN },
      body: new URLSearchParams(fields).toString(),
    });

  it("double opt-in, then one-click unsubscribe", async () => {
    const res = await form("/subscribe", { email: "Reader@Example.com" });
    expect(res.status).toBe(303);
    const token = (await outbox())[0].text.match(/token=([\w-]+)/)![1];
    expect((await env.DB.prepare("SELECT status FROM subscribers").first<any>()).status).toBe("pending");
    expect((await call(`/subscribe/confirm?token=${token}`)).status).toBe(200); // GET doesn't confirm
    expect((await env.DB.prepare("SELECT status FROM subscribers").first<any>()).status).toBe("pending");
    expect((await form("/subscribe/confirm", { token })).headers.get("Location")).toBe("/?subscribe=confirmed");
    const sub = await env.DB.prepare("SELECT status, unsubscribe_token FROM subscribers").first<any>();
    expect(sub.status).toBe("confirmed");

    // One-click from a mail client: POST without an Origin header.
    const oneClick = await call(`/unsubscribe?token=${sub.unsubscribe_token}`, { method: "POST", headers: { Origin: "" } });
    expect(oneClick.status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM subscribers").first<any>()).status).toBe("unsubscribed");
  });

  it("rejects bad emails", async () => {
    expect((await form("/subscribe", { email: "nope" })).headers.get("Location")).toBe("/?subscribe=bad");
  });
});

describe("sign-in code", () => {
  async function requestCode(email: string) {
    await env.DB.prepare("DELETE FROM dev_outbox").run();
    await postJson("/api/auth/request", { email });
    return (await outbox())[0].text.match(/code in the app: (\d{6})/)![1];
  }

  it("signs in with the emailed code, once", async () => {
    const code = await requestCode("alice@example.com");
    const res = await postJson("/api/auth/verify-code", { email: "alice@example.com", code });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toContain("emlog_session=");
    expect((await postJson("/api/auth/verify-code", { email: "alice@example.com", code })).status).toBe(400);
  });

  it("locks the code after 5 wrong guesses", async () => {
    const code = await requestCode("alice@example.com");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      expect((await postJson("/api/auth/verify-code", { email: "alice@example.com", code: wrong })).status).toBe(400);
    }
    expect((await postJson("/api/auth/verify-code", { email: "alice@example.com", code })).status).toBe(400);
  });
});

describe("dev mode", () => {
  it("is off unless DEV_MODE=true on localhost", async () => {
    expect(await json(await call("/api/auth/dev"))).toEqual({ enabled: false });
    expect((await postJson("/api/auth/dev-login", { email: "alice@example.com" })).status).toBe(404);
    env.DEV_MODE = "true";
    try {
      // Still off: the test origin isn't localhost.
      expect((await postJson("/api/auth/dev-login", { email: "alice@example.com" })).status).toBe(404);
    } finally {
      env.DEV_MODE = undefined;
    }
  });
});

describe("plain text", () => {
  it("matches what the server stores", async () => {
    const body = doc("one", "two");
    const id = await newPost(alice, "x", body);
    const row = await env.DB.prepare("SELECT body_text FROM posts WHERE id = ?").bind(id).first<{ body_text: string }>();
    expect(row!.body_text).toBe(toPlainText(body));
  });
});

describe("email html", () => {
  it("never puts double quotes inside style attributes", async () => {
    const { emailLayout, button, heading, postBodyEmail } = await import("../src/worker/templates");
    const html = emailLayout(heading("Hi") + button("https://x.test", "Go") + postBodyEmail("<p>x</p>"), "footer");
    for (const m of html.matchAll(/style="([^"]*)"/g)) expect(m[1]).not.toMatch(/[<>]/);
    expect(html).not.toMatch(/style="[^"]*"[^ >]/); // an attribute cut short leaves junk right after its closing quote
  });
});
