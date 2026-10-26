import { Hono } from "hono";
import { devEnabled } from "./auth";
import { runDigest } from "./notify";
import type { AppEnv } from "./types";

/** Local dev tools: read the emails the app "sent", and run the comment digest now. */
export const devRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    if (!devEnabled(c)) return c.json({ error: "not found" }, 404);
    await next();
  })
  .get("/outbox", async (c) => {
    const { results } = await c.env.DB.prepare(
      "SELECT id, to_addr, subject, html, text, created_at FROM dev_outbox ORDER BY created_at DESC LIMIT 100",
    ).all();
    return c.json({ emails: results });
  })
  .delete("/outbox", async (c) => {
    await c.env.DB.prepare("DELETE FROM dev_outbox").run();
    return c.json({ ok: true });
  })
  .post("/digest", async (c) => {
    const pending = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM comment_notifications WHERE sent_at IS NULL").first<{ n: number }>();
    const sent = await runDigest(c.env, { force: true });
    return c.json({ sent, pending: pending?.n ?? 0 });
  });
