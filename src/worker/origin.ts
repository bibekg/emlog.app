import type { Context } from "hono";

/**
 * The origin this request came in on, e.g. https://emlog.example.workers.dev.
 * Used for links in emails, the CSRF check and the cookie's Secure flag.
 * Safe to trust on Cloudflare: a request only reaches this Worker through a
 * hostname attached to it (workers.dev, a custom domain, or localhost in dev).
 */
export function requestOrigin(c: Context): string {
  return new URL(c.req.url).origin;
}
