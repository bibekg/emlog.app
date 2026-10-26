import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { call, signIn } from "./helpers";

async function seedPost(authorId: string, state: "draft" | "shared" | "public", imageId: string) {
  const now = Date.now();
  const postId = `p-${imageId}`;
  await env.DB.prepare(
    "INSERT INTO posts (id, author_id, slug, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(postId, authorId, postId, state, now, now)
    .run();
  await env.DB.prepare("INSERT INTO images (id, post_id, r2_key, created_at) VALUES (?, ?, ?, ?)")
    .bind(imageId, postId, `images/${imageId}.jpg`, now)
    .run();
  await env.IMAGES.put(`images/${imageId}.jpg`, "jpegbytes", { httpMetadata: { contentType: "image/jpeg" } });
}

describe("/img/<id>", () => {
  let alice: string;
  let bob: string;
  let aliceId: string;

  beforeEach(async () => {
    alice = await signIn("alice@example.com");
    bob = await signIn("bob@example.com");
    aliceId = (await env.DB.prepare("SELECT id FROM users WHERE email = 'alice@example.com'").first<{ id: string }>())!.id;
  });

  it("serves public-post images to anyone, cacheably", async () => {
    await seedPost(aliceId, "public", "pub");
    const res = await call("/img/pub");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(new TextDecoder().decode(await res.arrayBuffer())).toBe("jpegbytes");
  });

  it("serves shared-post images to both authors only", async () => {
    await seedPost(aliceId, "shared", "sh");
    expect((await call("/img/sh")).status).toBe(404);
    expect((await call("/img/sh", { cookie: alice })).status).toBe(200);
    const res = await call("/img/sh", { cookie: bob });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("private");
  });

  it("serves draft images to their author only", async () => {
    await seedPost(aliceId, "draft", "dr");
    expect((await call("/img/dr", { cookie: alice })).status).toBe(200);
    expect((await call("/img/dr", { cookie: bob })).status).toBe(404);
    expect((await call("/img/dr")).status).toBe(404);
  });

  it("404s unknown images", async () => {
    expect((await call("/img/nope", { cookie: alice })).status).toBe(404);
  });
});
