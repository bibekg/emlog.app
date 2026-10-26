import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { newId, randomToken, sha256 } from "./crypto";
import { escapeHtml, sendEmail } from "./email";
import { requestOrigin } from "./origin";
import { button, emailLayout, muted } from "./templates";
import type { AppEnv, User } from "./types";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

export const MAGIC_LINK_TTL = 15 * MINUTE;
/** Max sign-in emails per address per MAGIC_LINK_TTL window. */
export const MAGIC_LINK_RATE_LIMIT = 5;
/** Wrong sign-in codes allowed before that email's code stops working. */
export const CODE_ATTEMPTS = 5;
export const SESSION_TTL = 30 * DAY;
/** Sessions are extended when they have less than this left. */
const SESSION_REFRESH_BELOW = 15 * DAY;

export const SESSION_COOKIE = "emlog_session";

const USER_COLUMNS = "id, email, username, display_name, avatar_image_id";

export function allowedEmails(env: Env): Set<string> {
  return new Set(
    (env.ALLOWED_EMAILS ?? "")
      .split(",")
      .map((e) => normalizeEmail(e))
      .filter(Boolean),
  );
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isSecure(c: Context): boolean {
  return requestOrigin(c).startsWith("https://");
}

/** Dev conveniences (one-click sign-in, outbox) only work with DEV_MODE=true on localhost. */
export function devEnabled(c: Context<AppEnv>): boolean {
  const host = new URL(c.req.url).hostname;
  return c.env.DEV_MODE === "true" && (host === "localhost" || host === "127.0.0.1");
}

function setSessionCookie(c: Context, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL / 1000,
  });
}

/**
 * Loads the signed-in user (or null) into c.var.user on every request.
 * Also slides the session expiry forward for active users.
 */
export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("user", null);
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const now = Date.now();
    const hash = await sha256(token);
    const row = await c.env.DB.prepare(
      `SELECT u.id, u.email, u.username, u.display_name, u.avatar_image_id, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(hash, now)
      .first<User & { expires_at: number }>();

    // An author removed from the allowlist loses access immediately.
    if (row && allowedEmails(c.env).has(row.email)) {
      const { expires_at, ...user } = row;
      c.set("user", user);
      if (expires_at - now < SESSION_REFRESH_BELOW) {
        await c.env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
          .bind(now + SESSION_TTL, hash)
          .run();
        setSessionCookie(c, token);
      }
    }
  }
  await next();
};

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.user) return c.json({ error: "unauthorized" }, 401);
  await next();
};

/** Finds or creates the users row for an allowlisted email. */
export async function upsertUser(db: D1Database, email: string): Promise<User> {
  const existing = await db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`).bind(email).first<User>();
  if (existing) return existing;

  const local = email.split("@")[0];
  const base = local.replace(/[^a-z0-9-]/g, "").slice(0, 32) || "author";
  let username = base;
  for (let i = 2; await db.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first(); i++) {
    username = `${base}${i}`;
  }
  const user: User = { id: newId(), email, username, display_name: local, avatar_image_id: null };
  await db
    .prepare("INSERT INTO users (id, email, username, display_name, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(user.id, user.email, user.username, user.display_name, Date.now())
    .run();
  return user;
}

/** Both authors, creating rows for anyone who hasn't signed in yet. */
export async function allAuthors(env: Env): Promise<User[]> {
  const users: User[] = [];
  for (const email of allowedEmails(env)) users.push(await upsertUser(env.DB, email));
  return users;
}

async function startSession(c: Context<AppEnv>, email: string): Promise<User> {
  const db = c.env.DB;
  const now = Date.now();
  const user = await upsertUser(db, email);
  const sessionToken = randomToken();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(user.id, now),
    db
      .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(sessionToken), user.id, now, now + SESSION_TTL),
  ]);
  setSessionCookie(c, sessionToken);
  return user;
}

function sixDigitCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return n.toString().padStart(6, "0");
}

const INVALID_LINK = "This sign-in link is invalid or has expired. Request a new one.";
const WRONG_CODE = "That code didn't work. Check the latest email, or request a new code.";

export const authRoutes = new Hono<AppEnv>()
  /**
   * Request a sign-in email (a link plus a code). Always answers { ok: true }
   * so the response doesn't reveal which addresses are allowlisted.
   */
  .post("/request", async (c) => {
    const body = await c.req.json<{ email?: unknown }>().catch(() => ({}) as { email?: unknown });
    if (typeof body.email !== "string" || !body.email.includes("@")) {
      return c.json({ error: "Enter a valid email address." }, 400);
    }
    const email = normalizeEmail(body.email);
    if (!allowedEmails(c.env).has(email)) return c.json({ ok: true });

    const db = c.env.DB;
    const now = Date.now();
    const recent = await db
      .prepare("SELECT COUNT(*) AS n FROM magic_links WHERE email = ? AND created_at > ?")
      .bind(email, now - MAGIC_LINK_TTL)
      .first<{ n: number }>();
    if ((recent?.n ?? 0) >= MAGIC_LINK_RATE_LIMIT) return c.json({ ok: true });

    const token = randomToken();
    const code = sixDigitCode();
    await db.batch([
      db.prepare("DELETE FROM magic_links WHERE expires_at < ?").bind(now - DAY),
      db
        .prepare("INSERT INTO magic_links (token_hash, code_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(await sha256(token), await sha256(`${email}:${code}`), email, now, now + MAGIC_LINK_TTL),
    ]);

    const title = c.env.SITE_TITLE;
    const link = `${requestOrigin(c)}/app/auth/verify?token=${encodeURIComponent(token)}`;
    try {
      await sendEmail(c.env, {
        to: email,
        subject: `Sign in to ${title}`,
        text: `Sign in to ${title}:\n\n${link}\n\nOr enter this code in the app: ${code}\n\nThe link and code work once and expire in 15 minutes. If you didn't ask for this, ignore this email.`,
        html: emailLayout(
          `<p>Sign in to ${escapeHtml(title)}:</p>${button(link, "Sign in")}
<p>Or enter this code in the app:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:8px 0 24px">${code}</p>
${muted("The link and code work once and expire in 15 minutes. If you didn't ask for this, ignore this email.")}`,
        ),
      });
    } catch (err) {
      console.error("[auth] sign-in email failed:", err);
      return c.json({ error: "Couldn't send the sign-in email. Try again in a minute." }, 502);
    }
    return c.json({ ok: true });
  })

  /**
   * Exchange a magic-link token for a session. This is a POST from the app's
   * verify page (not a GET on the emailed link) so that email link scanners
   * that prefetch URLs can't burn the one-time token.
   */
  .post("/verify", async (c) => {
    const body = await c.req.json<{ token?: unknown }>().catch(() => ({}) as { token?: unknown });
    if (typeof body.token !== "string" || !body.token) {
      return c.json({ error: "Missing token." }, 400);
    }
    const now = Date.now();
    const link = await c.env.DB.prepare(
      `UPDATE magic_links SET used_at = ?
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
       RETURNING email`,
    )
      .bind(now, await sha256(body.token), now)
      .first<{ email: string }>();

    if (!link || !allowedEmails(c.env).has(link.email)) return c.json({ error: INVALID_LINK }, 400);
    return c.json({ user: await startSession(c, link.email) });
  })

  /** Sign in with the 6-digit code from the email. Wrong guesses count against the newest code. */
  .post("/verify-code", async (c) => {
    const body = await c.req.json<{ email?: unknown; code?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (typeof body.email !== "string" || typeof body.code !== "string") {
      return c.json({ error: "Enter your email and the code." }, 400);
    }
    const email = normalizeEmail(body.email);
    const code = body.code.replace(/\D/g, "");
    const db = c.env.DB;
    const now = Date.now();
    const link = await db
      .prepare(
        `SELECT token_hash, code_hash, attempts FROM magic_links
         WHERE email = ? AND used_at IS NULL AND expires_at > ? AND code_hash IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(email, now)
      .first<{ token_hash: string; code_hash: string; attempts: number }>();

    if (!link || link.attempts >= CODE_ATTEMPTS || !allowedEmails(c.env).has(email)) {
      return c.json({ error: WRONG_CODE }, 400);
    }
    if ((await sha256(`${email}:${code}`)) !== link.code_hash) {
      await db.prepare("UPDATE magic_links SET attempts = attempts + 1 WHERE token_hash = ?").bind(link.token_hash).run();
      return c.json({ error: WRONG_CODE }, 400);
    }
    const used = await db
      .prepare("UPDATE magic_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL RETURNING email")
      .bind(now, link.token_hash)
      .first();
    if (!used) return c.json({ error: WRONG_CODE }, 400);
    return c.json({ user: await startSession(c, email) });
  })

  .post("/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: isSecure(c) });
    return c.json({ ok: true });
  })

  /** Local dev only: the authors, for one-click sign-in. */
  .get("/dev", async (c) => {
    if (!devEnabled(c)) return c.json({ enabled: false });
    const users = await allAuthors(c.env);
    return c.json({ enabled: true, users: users.map((u) => ({ email: u.email, display_name: u.display_name })) });
  })

  /** Local dev only: sign in as an allowlisted author without email. */
  .post("/dev-login", async (c) => {
    if (!devEnabled(c)) return c.json({ error: "not found" }, 404);
    const { email } = await c.req.json<{ email?: string }>().catch(() => ({ email: undefined }));
    const normalized = normalizeEmail(email ?? "");
    if (!allowedEmails(c.env).has(normalized)) return c.json({ error: "Not an author." }, 400);
    return c.json({ user: await startSession(c, normalized) });
  });
