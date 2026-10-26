// Secrets and local-only settings aren't in wrangler.jsonc, so `wrangler types` can't see them.
interface Secrets {
  /** Comma-separated author emails. Exactly two in production. */
  ALLOWED_EMAILS: string;
  /** Resend API key. */
  RESEND_API_KEY?: string;
  /** "console": write emails to the dev outbox and log instead of sending. Also the behaviour when there's no API key. */
  EMAIL_MODE?: string;
  /** "true" enables one-click sign-in and the dev outbox. Only honoured on localhost. */
  DEV_MODE?: string;
}

interface Env extends Secrets {}
declare namespace Cloudflare {
  interface Env extends Secrets {}
}
