import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { authRoutes, loadSession, requireUser } from "./auth";
import { commentRoutes } from "./comments";
import { devRoutes } from "./dev";
import { exportRoutes } from "./export";
import { imageRoutes, imageUploadRoutes } from "./images";
import { meRoutes } from "./me";
import { runDigest } from "./notify";
import { requestOrigin } from "./origin";
import { postRoutes } from "./posts";
import { publicRoutes } from "./public";
import { searchRoutes } from "./search";
import type { AppEnv } from "./types";

const api = new Hono<AppEnv>()
  .get("/health", async (c) => {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ ok: true });
  })
  .route("/auth", authRoutes)
  .route("/dev", devRoutes)
  .use(requireUser)
  .route("/me", meRoutes)
  .route("/posts", postRoutes)
  .route("/images", imageUploadRoutes)
  .route("/search", searchRoutes)
  .route("/export", exportRoutes)
  .route("/", commentRoutes);

const sameOrigin = csrf({ origin: (origin, c) => origin === requestOrigin(c) });

const app = new Hono<AppEnv>()
  // Reject cross-site form posts. JSON requests from other origins already need a CORS
  // preflight, which we never grant. One-click unsubscribe comes from mail providers, so it's exempt.
  .use(async (c, next) => (c.req.path === "/unsubscribe" ? next() : sameOrigin(c, next)))
  .use(loadSession)
  .route("/api", api)
  .route("/img", imageRoutes)
  .route("/", publicRoutes)
  .notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "not found" }, 404) : c.text("Not found", 404)))
  .onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    return c.req.path.startsWith("/api/") ? c.json({ error: "Something went wrong." }, 500) : c.text("Something went wrong.", 500);
  });

export type ApiType = typeof api;
export { app };

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runDigest(env).then((n) => n && console.log(`[digest] sent ${n}`)));
  },
} satisfies ExportedHandler<Env>;
