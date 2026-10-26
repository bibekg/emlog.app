import { escapeHtml, excerpt, toHtml, type DocNode } from "../shared/content";
import { allAuthors } from "./auth";
import type { PostRow } from "./data";
import { sendEmail, sendEmails, type Email } from "./email";
import { button, emailLayout, heading, muted, postBodyEmail, quoteBlock } from "./templates";
import type { User } from "./types";

export const DIGEST_QUIET_MS = 30 * 60 * 1000;

/** New shared post: email the other author right away. */
export async function notifyShared(env: Env, post: PostRow, author: User, origin: string) {
  const others = (await allAuthors(env)).filter((u) => u.id !== author.id);
  const link = `${origin}/app/posts/${post.id}`;
  const intro = excerpt(post.body_text, 400);
  const title = post.title || "Untitled";
  await sendEmails(
    env,
    others.map((to) => ({
      to: to.email,
      subject: `${author.display_name} shared “${title}”`,
      text: `${author.display_name} shared a new post: ${title}\n\n${intro}\n\nRead it: ${link}`,
      html: emailLayout(
        `${muted(`${escapeHtml(author.display_name)} shared a new post`)}${heading(title)}
<p>${escapeHtml(intro)}</p>${button(link, "Read it")}`,
      ),
    })),
  );
}

/** New public post: the full post to every confirmed subscriber, each with their own unsubscribe link. */
export async function notifyPublished(env: Env, post: PostRow, author: User, origin: string) {
  const { results: subs } = await env.DB.prepare(
    "SELECT email, unsubscribe_token FROM subscribers WHERE status = 'confirmed'",
  ).all<{ email: string; unsubscribe_token: string }>();
  if (subs.length === 0) return;

  const url = `${origin}/posts/${author.username}/${post.slug}`;
  const doc = JSON.parse(post.body_json) as DocNode;
  const bodyHtml = toHtml(doc, { imageUrl: (id) => `${origin}/img/${id}`, email: true });
  const date = new Date(post.published_at ?? Date.now()).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const title = post.title || "Untitled";

  const emails: Email[] = subs.map((s) => {
    const unsubscribe = `${origin}/unsubscribe?token=${s.unsubscribe_token}`;
    return {
      to: s.email,
      subject: title,
      headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      text: `${title}\nby ${author.display_name} · ${date}\n\n${post.body_text}\n\nRead on the web: ${url}\n\nUnsubscribe: ${unsubscribe}`,
      html: emailLayout(
        `${heading(title)}${muted(`${escapeHtml(author.display_name)} · ${date} · <a href="${escapeHtml(url)}" style="color:#8a857c">Read on the web</a>`)}
${postBodyEmail(bodyHtml)}`,
        `You're getting this because you subscribed to ${escapeHtml(env.SITE_TITLE)}. <a href="${escapeHtml(unsubscribe)}" style="color:#8a857c">Unsubscribe</a>`,
      ),
    };
  });
  await sendEmails(env, emails);
}

/**
 * Comment digests. Each recipient gets one email once they've had no new
 * comment for 30 minutes, listing everything unsent. `force` skips the wait
 * (dev outbox button). Returns how many digests were sent.
 */
export async function runDigest(env: Env, { now = Date.now(), force = false } = {}): Promise<number> {
  const db = env.DB;
  const { results: due } = await db
    .prepare(
      `SELECT recipient_id, MAX(created_at) AS newest FROM comment_notifications
       WHERE sent_at IS NULL GROUP BY recipient_id HAVING ? OR MAX(created_at) <= ?`,
    )
    .bind(force ? 1 : 0, now - DIGEST_QUIET_MS)
    .all<{ recipient_id: string; newest: number }>();

  let sent = 0;
  for (const { recipient_id } of due) {
    const recipient = await db.prepare("SELECT id, email, display_name FROM users WHERE id = ?").bind(recipient_id).first<User>();
    const { results: rows } = await db
      .prepare(
        `SELECT n.id AS nid, n.origin, c.id, c.body_md, c.quote, c.parent_id, c.created_at, c.deleted_at,
           p.id AS post_id, p.title, p.state, u.display_name AS author
         FROM comment_notifications n
         JOIN comments c ON c.id = n.comment_id
         JOIN posts p ON p.id = c.post_id
         JOIN users u ON u.id = c.author_id
         WHERE n.recipient_id = ? AND n.sent_at IS NULL
         ORDER BY p.id, c.created_at`,
      )
      .bind(recipient_id)
      .all<{
        nid: string; origin: string | null; id: string; body_md: string; quote: string | null; parent_id: string | null;
        created_at: number; deleted_at: number | null; post_id: string; title: string; state: string; author: string;
      }>();

    // Skip comments deleted since, and posts moved back to Draft.
    const live = rows.filter((r) => !r.deleted_at && r.state !== "draft");
    if (recipient && live.length) {
      const origin = live.find((r) => r.origin)?.origin ?? "";
      const byPost = new Map<string, typeof live>();
      for (const r of live) byPost.set(r.post_id, [...(byPost.get(r.post_id) ?? []), r]);

      let html = heading(`${live.length} new comment${live.length === 1 ? "" : "s"}`);
      let text = "";
      for (const [postId, list] of byPost) {
        const title = list[0].title || "Untitled";
        html += `<h2 style="font-size:18px;margin:28px 0 8px">${escapeHtml(title)}</h2>`;
        text += `\n${title}\n`;
        for (const r of list) {
          const link = `${origin}/app/posts/${postId}#comment-${r.parent_id ?? r.id}`;
          const what = r.parent_id ? "replied" : r.quote ? "commented on" : "commented";
          html += `<div style="margin:12px 0 20px">${muted(`<strong style="color:#1f1d1a">${escapeHtml(r.author)}</strong> ${what}`)}
${r.quote ? quoteBlock(r.quote) : ""}<p style="margin:6px 0;white-space:pre-wrap">${escapeHtml(r.body_md)}</p>
<a href="${escapeHtml(link)}" style="color:#2f5d50;font-size:14px">Open thread</a></div>`;
          text += `\n${r.author} ${what}${r.quote ? ` “${r.quote}”` : ""}:\n${r.body_md}\n${link}\n`;
        }
      }
      await sendEmail(env, {
        to: recipient.email,
        subject: `${live.length} new comment${live.length === 1 ? "" : "s"} on ${env.SITE_TITLE}`,
        html: emailLayout(html),
        text: text.trim(),
      });
      sent++;
    }
    await db
      .prepare(`UPDATE comment_notifications SET sent_at = ? WHERE id IN (${rows.map(() => "?").join(",") || "NULL"})`)
      .bind(now, ...rows.map((r) => r.nid))
      .run();
  }
  return sent;
}
