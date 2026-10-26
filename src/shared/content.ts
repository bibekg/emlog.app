/**
 * Post content helpers shared by the Worker, the browser and scripts.
 *
 * A post body is Tiptap/ProseMirror JSON (the source of truth). Everything here
 * derives other forms from it: Markdown (export, copy), plain text (search,
 * comment anchoring), HTML (public pages, emails).
 */

export type Mark = { type: string; attrs?: Record<string, unknown> };
export type DocNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: Mark[];
};

export const EMPTY_DOC: DocNode = { type: "doc", content: [{ type: "paragraph" }] };

const TEXTBLOCKS = new Set(["paragraph", "heading", "codeBlock"]);
const LEAVES = new Set(["horizontalRule", "image", "hardBreak"]);

// ---------------------------------------------------------------------------
// Plain text + position index
// ---------------------------------------------------------------------------

/** Maps a run of plain-text characters to ProseMirror document positions. */
export type Segment = { text: number; pos: number; len: number };
export type TextIndex = { text: string; segments: Segment[] };

/**
 * Plain text of a document: textblocks joined by "\n", hard breaks as "\n".
 * Also returns where each run of characters lives in the ProseMirror document,
 * so a text offset (from a comment anchor) can become an editor position.
 */
export function buildTextIndex(doc: DocNode): TextIndex {
  let text = "";
  const segments: Segment[] = [];
  let first = true;

  // pos = position of the node's start (before its opening token).
  function walk(node: DocNode, pos: number): number {
    if (node.type === "text") {
      const t = node.text ?? "";
      segments.push({ text: text.length, pos, len: t.length });
      text += t;
      return t.length;
    }
    if (LEAVES.has(node.type)) {
      if (node.type === "hardBreak") {
        segments.push({ text: text.length, pos, len: 1 });
        text += "\n";
      }
      return 1;
    }
    if (TEXTBLOCKS.has(node.type)) {
      if (!first) text += "\n";
      first = false;
    }
    let inner = pos + 1;
    for (const child of node.content ?? []) inner += walk(child, inner);
    return inner - pos + 1;
  }

  // The doc node itself has no opening token: its content starts at 0.
  let pos = 0;
  for (const child of doc.content ?? []) pos += walk(child, pos);
  return { text, segments };
}

export function toPlainText(doc: DocNode): string {
  return buildTextIndex(doc).text;
}

/** Converts a plain-text offset to a document position, or null if it falls in a block separator. */
export function textOffsetToPos(index: TextIndex, offset: number, side: "start" | "end"): number | null {
  for (const s of index.segments) {
    const within = side === "start" ? offset >= s.text && offset < s.text + s.len : offset > s.text && offset <= s.text + s.len;
    if (within) return s.pos + (offset - s.text);
  }
  return null;
}

/** Converts a document position to a plain-text offset (the nearest one at or after it). */
export function posToTextOffset(index: TextIndex, pos: number): number {
  for (const s of index.segments) {
    if (pos <= s.pos) return s.text;
    if (pos <= s.pos + s.len) return s.text + (pos - s.pos);
  }
  return index.text.length;
}

export function wordCount(text: string): number {
  return text.match(/[\p{L}\p{N}'’-]+/gu)?.length ?? 0;
}

/** Minutes to read at ~230 words a minute, at least 1. */
export function readingMinutes(text: string): number {
  return Math.max(1, Math.round(wordCount(text) / 230));
}

/** The first non-empty block of text, trimmed to about `max` characters on a word boundary. */
export function excerpt(text: string, max = 240): string {
  const first = text.split("\n").find((l) => l.trim()) ?? "";
  if (first.length <= max) return first;
  return first.slice(0, max).replace(/\s+\S*$/, "") + "…";
}

/** Image ids referenced by a document (uploaded images only, not in-progress placeholders). */
export function imageIds(doc: DocNode): string[] {
  const ids: string[] = [];
  (function walk(n: DocNode) {
    if (n.type === "image" && typeof n.attrs?.id === "string" && n.attrs.id) ids.push(n.attrs.id);
    n.content?.forEach(walk);
  })(doc);
  return [...new Set(ids)];
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

function escapeMd(text: string): string {
  return text.replace(/([\\`*_~[\]])/g, "\\$1");
}

function escapeLineStart(line: string): string {
  return line.replace(/^(\s*)([#>+-]|\d+\.)(?=\s|$)/, "$1\\$2");
}

function inlineMd(nodes: DocNode[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "\\\n";
      let t = escapeMd(n.text ?? "");
      const marks = n.marks ?? [];
      for (const m of marks) {
        if (m.type === "bold") t = `**${t}**`;
        else if (m.type === "italic") t = `_${t}_`;
        else if (m.type === "strike") t = `~~${t}~~`;
        else if (m.type === "code") t = "`" + (n.text ?? "") + "`";
      }
      const link = marks.find((m) => m.type === "link");
      if (link) t = `[${t}](${String(link.attrs?.href ?? "")})`;
      return t;
    })
    .join("");
}

function indent(s: string, by: string, firstBy = by): string {
  return s
    .split("\n")
    .map((line, i) => (line ? (i === 0 ? firstBy : by) + line : line))
    .join("\n");
}

export type ImageUrl = (id: string) => string;

function blockMd(node: DocNode, imageUrl: ImageUrl): string | null {
  switch (node.type) {
    case "paragraph":
      return escapeLineStart(inlineMd(node.content));
    case "heading":
      return `${"#".repeat(Number(node.attrs?.level) || 2)} ${inlineMd(node.content)}`;
    case "blockquote":
      return blocksMd(node.content, imageUrl)
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
    case "bulletList":
    case "orderedList": {
      const start = Number(node.attrs?.start) || 1;
      return (node.content ?? [])
        .map((li, i) => {
          const marker = node.type === "bulletList" ? "- " : `${start + i}. `;
          return indent(blocksMd(li.content, imageUrl, "\n"), " ".repeat(marker.length), marker);
        })
        .join("\n");
    }
    case "codeBlock": {
      const code = (node.content ?? []).map((t) => t.text ?? "").join("");
      const fence = code.includes("```") ? "````" : "```";
      const lang = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case "horizontalRule":
      return "---";
    case "image": {
      const id = node.attrs?.id;
      if (typeof id !== "string" || !id) return null; // still uploading
      const alt = String(node.attrs?.alt ?? "").replace(/[[\]]/g, "");
      const caption = String(node.attrs?.caption ?? "").trim();
      return `![${alt}](${imageUrl(id)})` + (caption ? `\n_${escapeMd(caption)}_` : "");
    }
    default:
      return null;
  }
}

function blocksMd(nodes: DocNode[] = [], imageUrl: ImageUrl, sep = "\n\n"): string {
  return nodes
    .map((n) => blockMd(n, imageUrl))
    .filter((s): s is string => s !== null)
    .join(sep);
}

/** Markdown for a document. `imageUrl` decides how images are linked (relative for zips, absolute for copying). */
export function toMarkdown(doc: DocNode, imageUrl: ImageUrl = (id) => `/img/${id}`): string {
  return blocksMd(doc.content, imageUrl).replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------------------------------------------------------------------------
// HTML (public pages and emails)
// ---------------------------------------------------------------------------

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function safeHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[/#]/.test(trimmed) && !trimmed.startsWith("//")) return trimmed;
  return null;
}

function inlineHtml(nodes: DocNode[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "<br>";
      let t = escapeHtml(n.text ?? "");
      for (const m of n.marks ?? []) {
        if (m.type === "bold") t = `<strong>${t}</strong>`;
        else if (m.type === "italic") t = `<em>${t}</em>`;
        else if (m.type === "strike") t = `<s>${t}</s>`;
        else if (m.type === "code") t = `<code>${t}</code>`;
        else if (m.type === "link") {
          const href = safeHref(m.attrs?.href);
          if (href) t = `<a href="${escapeHtml(href)}">${t}</a>`;
        }
      }
      return t;
    })
    .join("");
}

export type HtmlOptions = { imageUrl: ImageUrl; email?: boolean };

function blockHtml(node: DocNode, o: HtmlOptions): string {
  const kids = () => (node.content ?? []).map((c) => blockHtml(c, o)).join("");
  switch (node.type) {
    case "paragraph":
      return `<p>${inlineHtml(node.content)}</p>`;
    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level) || 2, 2), 4);
      return `<h${level}>${inlineHtml(node.content)}</h${level}>`;
    }
    case "blockquote":
      return o.email
        ? `<blockquote style="margin:0;padding-left:16px;border-left:3px solid #ddd;color:#555">${kids()}</blockquote>`
        : `<blockquote>${kids()}</blockquote>`;
    case "bulletList":
      return `<ul>${kids()}</ul>`;
    case "orderedList":
      return `<ol start="${Number(node.attrs?.start) || 1}">${kids()}</ol>`;
    case "listItem":
      return `<li>${kids()}</li>`;
    case "codeBlock": {
      const code = escapeHtml((node.content ?? []).map((t) => t.text ?? "").join(""));
      return o.email
        ? `<pre style="background:#f5f5f3;padding:12px;border-radius:6px;overflow-x:auto;font-size:13px"><code>${code}</code></pre>`
        : `<pre><code>${code}</code></pre>`;
    }
    case "horizontalRule":
      return "<hr>";
    case "image": {
      const id = node.attrs?.id;
      if (typeof id !== "string" || !id) return "";
      const alt = escapeHtml(String(node.attrs?.alt ?? ""));
      const caption = String(node.attrs?.caption ?? "").trim();
      const w = Number(node.attrs?.width) || 0;
      const h = Number(node.attrs?.height) || 0;
      const size = w && h ? ` width="${w}" height="${h}"` : "";
      const style = o.email ? ` style="max-width:100%;height:auto;border-radius:6px"` : "";
      return `<figure${o.email ? ' style="margin:24px 0"' : ""}><img src="${escapeHtml(o.imageUrl(id))}" alt="${alt}"${size}${style} loading="lazy">${
        caption ? `<figcaption${o.email ? ' style="color:#777;font-size:14px;text-align:center"' : ""}>${escapeHtml(caption)}</figcaption>` : ""
      }</figure>`;
    }
    default:
      return "";
  }
}

export function toHtml(doc: DocNode, o: HtmlOptions): string {
  return (doc.content ?? []).map((n) => blockHtml(n, o)).join("\n");
}

// ---------------------------------------------------------------------------
// Comment anchoring (text-quote selectors)
// ---------------------------------------------------------------------------

export const ANCHOR_CONTEXT = 32;

export type Anchor = { quote: string; prefix: string; suffix: string; pos_hint: number };
export type Range = { start: number; end: number };

/** Builds an anchor for text[start, end), trimming surrounding whitespace. Null if nothing is selected. */
export function makeAnchor(text: string, start: number, end: number): Anchor | null {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (start >= end) return null;
  return {
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - ANCHOR_CONTEXT), start),
    suffix: text.slice(end, end + ANCHOR_CONTEXT),
    pos_hint: start,
  };
}

function commonSuffixLen(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefixLen(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** Quotes at least this long are distinctive enough to follow when moved, if they occur only once. */
const DISTINCTIVE_QUOTE = 24;

/**
 * Finds where an anchored comment belongs in (possibly edited) text.
 *
 * Every exact occurrence of the quote is a candidate. Each is scored by how
 * much of the stored prefix/suffix still surrounds it; ties go to the one
 * closest to pos_hint. A candidate with too little matching context is only
 * accepted if the quote is long and unique. Otherwise the comment is orphaned
 * (returns null) rather than attached to the wrong text.
 */
export function findAnchor(text: string, a: Anchor): Range | null {
  if (!a.quote) return null;
  const starts: number[] = [];
  for (let i = text.indexOf(a.quote); i !== -1; i = text.indexOf(a.quote, i + 1)) starts.push(i);
  if (starts.length === 0) return null;

  let best: { start: number; score: number; dist: number } | null = null;
  for (const start of starts) {
    const end = start + a.quote.length;
    const score =
      commonSuffixLen(a.prefix, text.slice(Math.max(0, start - a.prefix.length), start)) +
      commonPrefixLen(a.suffix, text.slice(end, end + a.suffix.length));
    const dist = Math.abs(start - a.pos_hint);
    if (!best || score > best.score || (score === best.score && dist < best.dist)) best = { start, score, dist };
  }

  const context = a.prefix.length + a.suffix.length;
  const enoughContext = context === 0 || best!.score >= Math.min(8, context);
  const distinctive = starts.length === 1 && a.quote.length >= DISTINCTIVE_QUOTE;
  if (!enoughContext && !distinctive) return null;
  return { start: best!.start, end: best!.start + a.quote.length };
}
