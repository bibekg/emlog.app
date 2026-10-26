import { escapeHtml } from "../shared/content";

// Single quotes only: these go inside style="..." attributes.
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;
const SERIF = `'Iowan Old Style', Georgia, serif`;

/** Wraps email content in a simple, readable layout. */
export function emailLayout(inner: string, footer = ""): string {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#fbfaf7">
<div style="max-width:600px;margin:0 auto;padding:32px 20px;font-family:${FONT};font-size:16px;line-height:1.6;color:#1f1d1a">
${inner}
${footer ? `<div style="margin-top:40px;padding-top:16px;border-top:1px solid #e6e2da;color:#8a857c;font-size:13px">${footer}</div>` : ""}
</div></body></html>`;
}

export function button(href: string, label: string): string {
  return `<p style="margin:24px 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:#2f5d50;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${escapeHtml(label)}</a></p>`;
}

export function heading(text: string): string {
  return `<h1 style="font-family:${SERIF};font-size:26px;line-height:1.25;margin:0 0 8px">${escapeHtml(text)}</h1>`;
}

export function muted(text: string): string {
  return `<p style="color:#8a857c;font-size:14px;margin:0 0 16px">${text}</p>`;
}

/** Styles for full post bodies in email. */
export function postBodyEmail(html: string): string {
  return `<div style="font-family:${SERIF};font-size:18px;line-height:1.7">${html}</div>`;
}

export function quoteBlock(text: string): string {
  return `<blockquote style="margin:8px 0;padding:2px 0 2px 12px;border-left:3px solid #e8c766;color:#6b665d;font-style:italic">${escapeHtml(text)}</blockquote>`;
}
