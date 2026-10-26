import { Hono, type Context } from "hono";
import { escapeHtml, excerpt, readingMinutes, toHtml, type DocNode } from "../shared/content";
import { listComments } from "./comments";
import { newId, randomToken } from "./crypto";
import type { PostRow } from "./data";
import { sendEmail } from "./email";
import { requestOrigin } from "./origin";
import { button, emailLayout, muted } from "./templates";
import type { AppEnv } from "./types";

const e = escapeHtml;

type Meta = { title: string; description?: string; url?: string; image?: string; type?: string };

const CSS = `
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1f1d1a;--muted:#77736b;--line:#e6e2da;--accent:#2f5d50;--accent-fg:#fff;--hl:#f7e7a6;
--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--serif:"Iowan Old Style",ui-serif,Georgia,serif}
@media (prefers-color-scheme:dark){:root{--bg:#171614;--fg:#ece8e1;--muted:#9a958c;--line:#2c2a27;--accent:#7fb8a4;--accent-fg:#10201b;--hl:#5a4c1c}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg)}
body{font:16px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
.wrap{max-width:42rem;margin:0 auto;padding:0 1.25rem}
a{color:var(--accent)}
.site{display:flex;align-items:center;justify-content:space-between;padding:1.5rem 0;border-bottom:1px solid var(--line)}
.site a.title{font:600 1.4rem/1 var(--serif);color:inherit;text-decoration:none;letter-spacing:-.01em}
.site a.signin{color:var(--muted);font-size:.9rem;text-decoration:none}
main{padding:2.5rem 0 4rem}
.list{list-style:none;margin:0;padding:0}.list li{padding:1.5rem 0;border-bottom:1px solid var(--line)}
.list a.t{font:600 1.45rem/1.3 var(--serif);color:inherit;text-decoration:none;display:block;margin:.4rem 0}
.list a.t:hover{color:var(--accent)}.list p{margin:0;color:var(--muted)}
.byline{display:flex;align-items:center;gap:.5rem;color:var(--muted);font-size:.9rem}
.av{width:28px;height:28px;border-radius:50%;object-fit:cover;background:var(--line);display:inline-grid;place-items:center;font-size:.75rem;font-weight:600;color:var(--fg)}
.empty{color:var(--muted)}
article h1{font:650 2.3rem/1.15 var(--serif);letter-spacing:-.015em;margin:.75rem 0 2rem}
.prose{font:1.17rem/1.75 var(--serif)}
.prose>*{margin:0}.prose>*+*{margin-top:1.15em}
.prose h2,.prose h3,.prose h4{font-family:var(--sans);line-height:1.3;margin-top:1.8em}.prose h2{font-size:1.35rem}.prose h3{font-size:1.15rem}
.prose ul,.prose ol{padding-left:1.4em}.prose li+li{margin-top:.3em}
.prose blockquote{margin-left:0;padding-left:1rem;border-left:3px solid var(--line);color:var(--muted);font-style:italic}
.prose pre{font:.9rem/1.5 ui-monospace,Menlo,monospace;background:color-mix(in srgb,var(--fg) 5%,transparent);padding:.9rem 1rem;border-radius:8px;overflow-x:auto}
.prose hr{border:0;border-top:1px solid var(--line);margin:2em 0}
.prose figure{margin-inline:0}.prose img{max-width:100%;height:auto;border-radius:6px;display:block}
.prose figcaption{font:.875rem/1.4 var(--sans);color:var(--muted);margin-top:.5rem;text-align:center}
.comments{margin-top:3.5rem;padding-top:1.5rem;border-top:1px solid var(--line)}
.comments h2{font-size:1rem;margin:0 0 1rem}
.thread{margin:0 0 1.5rem}.thread .reply{margin-left:1.5rem;margin-top:.75rem}
.c-head{display:flex;gap:.5rem;align-items:baseline;font-size:.875rem;color:var(--muted)}.c-head strong{color:var(--fg)}
.c-body{white-space:pre-wrap;margin:.2rem 0 0}
.c-quote{margin:.25rem 0 .4rem;padding:.1rem .6rem;border-left:3px solid var(--hl);color:var(--muted);font:italic .95rem/1.5 var(--serif)}
.subscribe{margin-top:3rem;padding:1.25rem;border:1px solid var(--line);border-radius:12px}
.subscribe h2{font-size:1rem;margin:0 0 .25rem}.subscribe p{margin:0 0 .75rem;color:var(--muted);font-size:.95rem}
.subscribe form{display:flex;gap:.5rem;flex-wrap:wrap}
input[type=email]{flex:1;min-width:12rem;font:inherit;font-size:1rem;padding:.6rem .8rem;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
button{font:inherit;font-weight:600;padding:.6rem 1rem;border:0;border-radius:8px;background:var(--accent);color:var(--accent-fg);cursor:pointer}
.notice{padding:.75rem 1rem;border-radius:8px;background:color-mix(in srgb,var(--accent) 12%,transparent);margin-bottom:2rem}
.center{text-align:center;padding:3rem 0}
`;

function page(c: Context<AppEnv>, meta: Meta, body: string, status: 200 | 400 | 404 = 200) {
  const site = c.env.SITE_TITLE;
  const title = meta.title === site ? site : `${meta.title} · ${site}`;
  const og = [
    `<meta property="og:site_name" content="${e(site)}">`,
    `<meta property="og:title" content="${e(meta.title)}">`,
    `<meta property="og:type" content="${meta.type ?? "website"}">`,
    meta.url && `<meta property="og:url" content="${e(meta.url)}">`,
    meta.description && `<meta property="og:description" content="${e(meta.description)}">`,
    meta.description && `<meta name="description" content="${e(meta.description)}">`,
    meta.image && `<meta property="og:image" content="${e(meta.image)}">`,
    `<meta name="twitter:card" content="${meta.image ? "summary_large_image" : "summary"}">`,
    meta.url && `<link rel="canonical" href="${e(meta.url)}">`,
  ]
    .filter(Boolean)
    .join("\n");
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${e(title)}</title>
${og}
<link rel="icon" href="/icons/icon-192.png">
<style>${CSS}</style></head><body><div class="wrap">
<header class="site"><a class="title" href="/">${e(site)}</a><a class="signin" href="/app">Sign in</a></header>
<main>${body}</main></div></body></html>`,
    status,
  );
}

function avatar(name: string, imageId: string | null): string {
  if (imageId) return `<img class="av" src="/img/${e(imageId)}" alt="">`;
  return `<span class="av" aria-hidden="true">${e(name.slice(0, 1).toUpperCase())}</span>`;
}

function fmtDate(ms: number | null): string {
  return new Date(ms ?? 0).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function subscribeBox(): string {
  return `<section class="subscribe"><h2>Subscribe</h2><p>Get new posts by email. No spam, unsubscribe anytime.</p>
<form method="post" action="/subscribe"><input type="email" name="email" required placeholder="you@example.com" autocomplete="email">
<button type="submit">Subscribe</button></form></section>`;
}

const NOTICES: Record<string, string> = {
  check: "Almost there: check your email for a confirmation link.",
  confirmed: "You're subscribed. New posts will arrive by email.",
  invalid: "That link is invalid or has expired.",
  bad: "Enter a valid email address.",
};

type PublicPost = Pick<PostRow, "id" | "title" | "slug" | "body_text" | "published_at"> & {
  username: string;
  display_name: string;
  avatar_image_id: string | null;
};

export const publicRoutes = new Hono<AppEnv>()
  /** Home: every public post, newest first. */
  .get("/", async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT p.id, p.title, p.slug, p.body_text, p.published_at, u.username, u.display_name, u.avatar_image_id
       FROM posts p JOIN users u ON u.id = p.author_id WHERE p.state = 'public' ORDER BY p.published_at DESC`,
    ).all<PublicPost>();
    const notice = NOTICES[c.req.query("subscribe") ?? ""];
    const list = results.length
      ? `<ul class="list">${results
          .map(
            (p) => `<li><div class="byline">${avatar(p.display_name, p.avatar_image_id)}<span>${e(p.display_name)}</span><span>·</span><span>${fmtDate(p.published_at)}</span></div>
<a class="t" href="/posts/${e(p.username)}/${e(p.slug)}">${e(p.title)}</a><p>${e(excerpt(p.body_text, 200))}</p></li>`,
          )
          .join("")}</ul>`
      : `<p class="empty">Nothing here yet.</p>`;
    return page(
      c,
      { title: c.env.SITE_TITLE, url: `${requestOrigin(c)}/`, description: `${c.env.SITE_TITLE}: a little blog for two.` },
      `${notice ? `<div class="notice">${e(notice)}</div>` : ""}${list}${subscribeBox()}`,
    );
  })

  /** A public post's permalink, with its comments. */
  .get("/posts/:username/:slug", async (c) => {
    const db = c.env.DB;
    const post = await db
      .prepare(
        `SELECT p.*, u.username, u.display_name, u.avatar_image_id FROM posts p JOIN users u ON u.id = p.author_id
         WHERE u.username = ? AND p.slug = ? AND p.state = 'public'`,
      )
      .bind(c.req.param("username"), c.req.param("slug"))
      .first<PostRow & PublicPost>();
    if (!post) return page(c, { title: "Not found" }, `<p class="center empty">This post doesn't exist, or isn't public.</p>`, 404);

    const origin = requestOrigin(c);
    const doc = JSON.parse(post.body_json) as DocNode;
    const firstImage = doc.content?.find((n) => n.type === "image" && typeof n.attrs?.id === "string")?.attrs?.id as string | undefined;
    const comments = await listComments(db, post.id, null);
    const top = comments.filter((cm) => !cm.parent_id);
    const one = (cm: (typeof comments)[number], reply: boolean) =>
      `<div class="${reply ? "reply" : ""}" id="comment-${e(cm.id)}"><div class="c-head"><strong>${e(cm.author.display_name)}</strong><span>${fmtDate(cm.created_at)}</span></div>
${!reply && cm.anchor ? `<div class="c-quote">${e(cm.anchor.quote)}</div>` : ""}
<p class="c-body">${cm.deleted ? "<em>Deleted comment</em>" : e(cm.body)}</p></div>`;
    const commentsHtml = top.length
      ? `<section class="comments"><h2>${comments.filter((x) => !x.deleted).length} comment${comments.length === 1 ? "" : "s"}</h2>${top
          .map((t) => `<div class="thread">${one(t, false)}${comments.filter((r) => r.parent_id === t.id).map((r) => one(r, true)).join("")}</div>`)
          .join("")}</section>`
      : "";

    const minutes = readingMinutes(post.body_text);
    return page(
      c,
      {
        title: post.title,
        description: excerpt(post.body_text, 200),
        url: `${origin}/posts/${post.username}/${post.slug}`,
        image: firstImage ? `${origin}/img/${firstImage}` : undefined,
        type: "article",
      },
      `<article><div class="byline">${avatar(post.display_name, post.avatar_image_id)}<span>${e(post.display_name)}</span><span>·</span>
<span>${fmtDate(post.published_at)}</span><span>·</span><span>${minutes} min read</span></div>
<h1>${e(post.title)}</h1><div class="prose">${toHtml(doc, { imageUrl: (id) => `/img/${id}` })}</div></article>
${commentsHtml}${subscribeBox()}`,
    );
  })

  /** Subscribe (double opt-in): always answers the same way, and sends a confirmation link. */
  .post("/subscribe", async (c) => {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const email = String(form.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return c.redirect("/?subscribe=bad", 303);

    const db = c.env.DB;
    const existing = await db
      .prepare("SELECT id, status, created_at FROM subscribers WHERE email = ?")
      .bind(email)
      .first<{ id: string; status: string; created_at: number }>();
    if (existing?.status === "confirmed") return c.redirect("/?subscribe=check", 303);

    const confirmToken = randomToken();
    if (existing) {
      await db.prepare("UPDATE subscribers SET status = 'pending', confirm_token = ? WHERE id = ?").bind(confirmToken, existing.id).run();
    } else {
      await db
        .prepare("INSERT INTO subscribers (id, email, status, confirm_token, unsubscribe_token, created_at) VALUES (?, ?, 'pending', ?, ?, ?)")
        .bind(newId(), email, confirmToken, randomToken(), Date.now())
        .run();
    }
    const link = `${requestOrigin(c)}/subscribe/confirm?token=${confirmToken}`;
    const site = c.env.SITE_TITLE;
    try {
      await sendEmail(c.env, {
        to: email,
        subject: `Confirm your subscription to ${site}`,
        text: `Confirm you want new posts from ${site} by email:\n\n${link}\n\nIf you didn't ask for this, ignore this email.`,
        html: emailLayout(`<p>Confirm you want new posts from ${e(site)} by email.</p>${button(link, "Confirm subscription")}
${muted("If you didn't ask for this, ignore this email and you won't hear from us.")}`),
      });
    } catch (err) {
      console.error("[subscribe] confirmation email failed:", err);
    }
    return c.redirect("/?subscribe=check", 303);
  })

  /** Confirmation page. A button (POST) rather than confirming on GET, so link scanners can't subscribe people. */
  .get("/subscribe/confirm", (c) => {
    const token = c.req.query("token") ?? "";
    return page(
      c,
      { title: "Confirm subscription" },
      `<div class="center"><p>Confirm you want new posts by email.</p>
<form method="post" action="/subscribe/confirm"><input type="hidden" name="token" value="${e(token)}"><button type="submit">Confirm subscription</button></form></div>`,
    );
  })
  .post("/subscribe/confirm", async (c) => {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const token = String(form.token ?? "");
    const row = token
      ? await c.env.DB.prepare(
          "UPDATE subscribers SET status = 'confirmed', confirm_token = NULL WHERE confirm_token = ? RETURNING id",
        )
          .bind(token)
          .first()
      : null;
    return c.redirect(row ? "/?subscribe=confirmed" : "/?subscribe=invalid", 303);
  })

  /** One-click unsubscribe: the link in every email (GET) and mail clients' List-Unsubscribe-Post (POST). */
  .on(["GET", "POST"], "/unsubscribe", async (c) => {
    const token = c.req.query("token") ?? "";
    const row = token
      ? await c.env.DB.prepare("UPDATE subscribers SET status = 'unsubscribed' WHERE unsubscribe_token = ? RETURNING email")
          .bind(token)
          .first<{ email: string }>()
      : null;
    if (c.req.method === "POST") return c.body(null, row ? 200 : 404);
    if (!row) return page(c, { title: "Unsubscribe" }, `<p class="center empty">That unsubscribe link is invalid.</p>`, 404);
    return page(
      c,
      { title: "Unsubscribed" },
      `<div class="center"><p>${e(row.email)} won't get any more emails.</p>
<form method="post" action="/subscribe"><input type="hidden" name="email" value="${e(row.email)}"><button type="submit">Resubscribe</button></form></div>`,
    );
  });
