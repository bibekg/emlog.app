import { Hono } from "hono";
import type { AppEnv } from "./types";

export const meRoutes = new Hono<AppEnv>()
  .get("/", (c) => c.json({ user: c.var.user }))
  /** Update display name and/or avatar (an image id this author uploaded, or null). */
  .patch("/", async (c) => {
    const me = c.var.user!;
    const b = await c.req.json<{ display_name?: unknown; avatar_image_id?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const db = c.env.DB;
    if (b.display_name !== undefined) {
      const name = typeof b.display_name === "string" ? b.display_name.trim().slice(0, 60) : "";
      if (!name) return c.json({ error: "Display name can't be empty." }, 400);
      await db.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(name, me.id).run();
    }
    if (b.avatar_image_id !== undefined) {
      const id = b.avatar_image_id === null ? null : String(b.avatar_image_id);
      if (id) {
        const img = await db.prepare("SELECT 1 FROM images WHERE id = ? AND uploader_id = ?").bind(id, me.id).first();
        if (!img) return c.json({ error: "Unknown image." }, 400);
      }
      await db.prepare("UPDATE users SET avatar_image_id = ? WHERE id = ?").bind(id, me.id).run();
    }
    const user = await db.prepare("SELECT id, email, username, display_name, avatar_image_id FROM users WHERE id = ?").bind(me.id).first();
    return c.json({ user });
  });
