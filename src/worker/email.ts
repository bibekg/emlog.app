import { newId } from "./crypto";

export type Email = {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
};

export { escapeHtml } from "../shared/content";

function consoleMode(env: Env): boolean {
  return !env.RESEND_API_KEY || env.EMAIL_MODE === "console";
}

async function toOutbox(env: Env, emails: Email[]) {
  const now = Date.now();
  for (const e of emails) {
    console.log(`[email] to=${e.to} subject=${JSON.stringify(e.subject)}\n${e.text}`);
  }
  try {
    await env.DB.batch(
      emails.map((e, i) =>
        env.DB.prepare("INSERT INTO dev_outbox (id, to_addr, subject, html, text, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(
          newId(),
          e.to,
          e.subject,
          e.html,
          e.text,
          now + i,
        ),
      ),
    );
  } catch {
    // Outbox table missing (old database): the console log is enough.
  }
}

async function resend(env: Env, path: string, body: unknown) {
  const res = await fetch(`https://api.resend.com${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Resend failed: ${res.status} ${await res.text()}`);
}

/**
 * Sends one email through Resend. With no RESEND_API_KEY, or EMAIL_MODE=console,
 * it's logged and written to the dev outbox instead.
 */
export async function sendEmail(env: Env, email: Email): Promise<void> {
  if (consoleMode(env)) return toOutbox(env, [email]);
  await resend(env, "/emails", { from: env.EMAIL_FROM, ...email });
}

/** Sends many emails, 100 per Resend batch call. */
export async function sendEmails(env: Env, emails: Email[]): Promise<void> {
  if (emails.length === 0) return;
  if (consoleMode(env)) return toOutbox(env, emails);
  for (let i = 0; i < emails.length; i += 100) {
    await resend(
      env,
      "/emails/batch",
      emails.slice(i, i + 100).map((e) => ({ from: env.EMAIL_FROM, ...e })),
    );
  }
}
