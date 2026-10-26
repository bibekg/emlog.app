import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { MAGIC_LINK_RATE_LIMIT } from "../src/worker/auth";
import { sha256 } from "../src/worker/crypto";
import { call, postJson, requestToken, sessionCookie, signIn } from "./helpers";

describe("magic-link sign-in", () => {
  it("signs in an allowlisted author and creates their user row", async () => {
    const token = await requestToken("alice@example.com");
    expect(token).toBeTruthy();

    const res = await postJson("/api/auth/verify", { token: decodeURIComponent(token!) });
    expect(res.status).toBe(200);
    const { user } = await res.json<{ user: { email: string; username: string } }>();
    expect(user).toMatchObject({ email: "alice@example.com", username: "alice" });

    const setCookie = res.headers.get("Set-Cookie")!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const me = await call("/api/me", { cookie: sessionCookie(res)! });
    expect(me.status).toBe(200);
    expect((await me.json<{ user: { email: string } }>()).user.email).toBe("alice@example.com");
  });

  it("links to the address the request came in on", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await postJson("/api/auth/request", { email: "alice@example.com" });
      expect(log.mock.calls.join("\n")).toContain("https://emlog.test/app/auth/verify?token=");
    } finally {
      log.mockRestore();
    }
  });

  it("matches the allowlist case-insensitively", async () => {
    const cookie = await signIn("  BOB@example.COM ");
    const me = await call("/api/me", { cookie });
    expect((await me.json<{ user: { email: string } }>()).user.email).toBe("bob@example.com");
  });

  it("reuses the same user row on later sign-ins", async () => {
    await signIn("alice@example.com");
    await signIn("alice@example.com");
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())!;
    expect(n).toBe(1);
  });

  it("gives the same answer for non-allowlisted emails but sends nothing", async () => {
    const res = await postJson("/api/auth/request", { email: "mallory@example.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await requestToken("mallory@example.com")).toBeNull();
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM magic_links").first<{ n: number }>())!;
    expect(n).toBe(0);
  });

  it("answers with a clear error when the email provider fails", async () => {
    const original = env.RESEND_API_KEY;
    env.RESEND_API_KEY = "re_test";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"message":"domain is not verified"}', { status: 403 }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await postJson("/api/auth/request", { email: "alice@example.com" });
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "Couldn't send the sign-in email. Try again in a minute." });
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      env.RESEND_API_KEY = original;
      fetchSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("rejects malformed email input", async () => {
    expect((await postJson("/api/auth/request", { email: "nope" })).status).toBe(400);
    expect((await postJson("/api/auth/request", {})).status).toBe(400);
  });

  it("stores only token hashes", async () => {
    const token = decodeURIComponent((await requestToken("alice@example.com"))!);
    const row = await env.DB.prepare("SELECT token_hash FROM magic_links").first<{ token_hash: string }>();
    expect(row!.token_hash).toBe(await sha256(token));
    expect(row!.token_hash).not.toContain(token);
  });

  it("lets a link be used only once", async () => {
    const token = decodeURIComponent((await requestToken("alice@example.com"))!);
    expect((await postJson("/api/auth/verify", { token })).status).toBe(200);
    expect((await postJson("/api/auth/verify", { token })).status).toBe(400);
  });

  it("rejects expired links", async () => {
    const token = decodeURIComponent((await requestToken("alice@example.com"))!);
    await env.DB.prepare("UPDATE magic_links SET expires_at = ?").bind(Date.now() - 1).run();
    expect((await postJson("/api/auth/verify", { token })).status).toBe(400);
  });

  it("rejects unknown tokens", async () => {
    expect((await postJson("/api/auth/verify", { token: "made-up" })).status).toBe(400);
    expect((await postJson("/api/auth/verify", {})).status).toBe(400);
  });

  it("rate-limits sign-in emails per address", async () => {
    for (let i = 0; i < MAGIC_LINK_RATE_LIMIT; i++) {
      expect(await requestToken("alice@example.com")).toBeTruthy();
    }
    expect(await requestToken("alice@example.com")).toBeNull();
    // Another address is unaffected.
    expect(await requestToken("bob@example.com")).toBeTruthy();
  });

  it("rejects a valid link once the email is removed from the allowlist", async () => {
    const token = decodeURIComponent((await requestToken("alice@example.com"))!);
    const original = env.ALLOWED_EMAILS;
    env.ALLOWED_EMAILS = "bob@example.com";
    try {
      expect((await postJson("/api/auth/verify", { token })).status).toBe(400);
    } finally {
      env.ALLOWED_EMAILS = original;
    }
  });
});

describe("sessions", () => {
  it("requires a session for the API", async () => {
    expect((await call("/api/me")).status).toBe(401);
    expect((await call("/api/me", { cookie: "emlog_session=garbage" })).status).toBe(401);
  });

  it("signs out and invalidates the session", async () => {
    const cookie = await signIn("alice@example.com");
    const res = await call("/api/auth/logout", { method: "POST", cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toMatch(/emlog_session=;/);
    expect((await call("/api/me", { cookie })).status).toBe(401);
  });

  it("rejects expired sessions", async () => {
    const cookie = await signIn("alice@example.com");
    await env.DB.prepare("UPDATE sessions SET expires_at = ?").bind(Date.now() - 1).run();
    expect((await call("/api/me", { cookie })).status).toBe(401);
  });

  it("extends sessions that are close to expiring", async () => {
    const cookie = await signIn("alice@example.com");
    const soon = Date.now() + 60_000;
    await env.DB.prepare("UPDATE sessions SET expires_at = ?").bind(soon).run();
    const res = await call("/api/me", { cookie });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBe(cookie);
    const row = await env.DB.prepare("SELECT expires_at FROM sessions").first<{ expires_at: number }>();
    expect(row!.expires_at).toBeGreaterThan(soon);
  });

  it("drops access immediately when an author leaves the allowlist", async () => {
    const cookie = await signIn("alice@example.com");
    const original = env.ALLOWED_EMAILS;
    env.ALLOWED_EMAILS = "bob@example.com";
    try {
      expect((await call("/api/me", { cookie })).status).toBe(401);
    } finally {
      env.ALLOWED_EMAILS = original;
    }
  });
});

describe("CSRF", () => {
  it("rejects cross-site form posts", async () => {
    const res = await call("/api/auth/request", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" },
      body: "email=alice@example.com",
    });
    expect(res.status).toBe(403);
  });
});
