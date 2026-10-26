import { env } from "cloudflare:test";
import { vi } from "vitest";
import { app } from "../src/worker";

export const ORIGIN = "https://emlog.test";

export function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", ORIGIN);
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, env);
}

export function postJson(path: string, body: unknown, cookie?: string) {
  return call(path, { method: "POST", body: JSON.stringify(body), cookie });
}

/** Requests a magic link and returns the token from the (console-logged) email, or null if none was sent. */
export async function requestToken(email: string): Promise<string | null> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const res = await postJson("/api/auth/request", { email });
    if (res.status !== 200) throw new Error(`request failed: ${res.status}`);
    const printed = log.mock.calls.map((args) => args.join(" ")).join("\n");
    return printed.match(/token=([A-Za-z0-9_%-]+)/)?.[1] ?? null;
  } finally {
    log.mockRestore();
  }
}

/** Full sign-in. Returns the session cookie ("name=value"). */
export async function signIn(email: string): Promise<string> {
  const token = await requestToken(email);
  if (!token) throw new Error("no magic link sent");
  const res = await postJson("/api/auth/verify", { token: decodeURIComponent(token) });
  if (res.status !== 200) throw new Error(`verify failed: ${res.status}`);
  return sessionCookie(res)!;
}

export function sessionCookie(res: Response): string | null {
  const header = res.headers.get("Set-Cookie");
  const m = header?.match(/emlog_session=([^;]*)/);
  return m ? `emlog_session=${m[1]}` : null;
}
