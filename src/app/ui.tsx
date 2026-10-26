import { useEffect, useRef, useState, type ReactNode } from "react";
import { REACTIONS, type Author, type PostState, type Reaction } from "./api";

export type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): [Load<T>, () => void, (d: T) => void] {
  const [state, setState] = useState<Load<T>>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    fn().then(
      (data) => live && setState({ status: "ok", data }),
      (err: Error) => live && setState({ status: "error", message: err.message }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  return [state, () => setNonce((n) => n + 1), (data: T) => setState({ status: "ok", data })];
}

export function Status({ state }: { state: Load<unknown> }) {
  if (state.status === "loading") return <p className="muted empty">Loading…</p>;
  if (state.status === "error") return <p className="error empty">{state.message}</p>;
  return null;
}

export function formatDate(ms: number, withTime = false): string {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

/** "just now", "5m", "3h", "2d", then a date. */
export function timeAgo(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return formatDate(ms);
}

export function Avatar({ author, size = 28 }: { author: Pick<Author, "display_name" | "avatar_image_id">; size?: number }) {
  const style = { width: size, height: size, fontSize: size * 0.42 };
  if (author.avatar_image_id) return <img className="avatar" style={style} src={`/img/${author.avatar_image_id}`} alt="" />;
  return (
    <span className="avatar" style={style} aria-hidden="true">
      {author.display_name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function StateBadge({ state }: { state: PostState }) {
  const label = state === "public" ? "Public" : state === "shared" ? "Shared" : "Draft";
  return <span className={`badge ${state}`}>{label}</span>;
}

export const STATE_INFO: Record<PostState, { label: string; detail: string }> = {
  draft: { label: "Draft", detail: "Only you" },
  shared: { label: "Shared", detail: "Both of you" },
  public: { label: "Public", detail: "Anyone, plus subscribers" },
};

/** The smiley button and emoji palette. */
export function ReactionPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <span className="add-reaction" ref={ref}>
      <button className="chip add" onClick={() => setOpen((o) => !o)} aria-label="Add reaction" aria-expanded={open}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M8.5 14.5s1.2 1.5 3.5 1.5 3.5-1.5 3.5-1.5M9 9.5h.01M15 9.5h.01" />
        </svg>
      </button>
      {open && (
        <span className="palette" role="menu">
          {REACTIONS.map((e) => (
            <button
              key={e}
              role="menuitem"
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

export function Reactions({
  reactions,
  onToggle,
  disabled,
  compact,
  picker = true,
}: {
  reactions: Reaction[];
  onToggle: (emoji: string) => void;
  disabled?: boolean;
  compact?: boolean;
  picker?: boolean;
}) {
  if (reactions.length === 0 && (!picker || disabled)) return null;
  return (
    <div className={`reactions${compact ? " compact" : ""}`}>
      {reactions.map((r) => (
        <button
          key={r.emoji}
          className={`chip${r.mine ? " mine" : ""}`}
          title={r.names.join(", ")}
          onClick={() => onToggle(r.emoji)}
          disabled={disabled}
          aria-pressed={r.mine}
        >
          <span>{r.emoji}</span>
          <span className="n">{r.count}</span>
        </button>
      ))}
      {!disabled && picker && <ReactionPicker onPick={onToggle} />}
    </div>
  );
}

/** A small modal for confirmations (the app frame can't rely on window.confirm). */
export function Dialog({
  title,
  children,
  confirm,
  onConfirm,
  onCancel,
  danger,
  busy,
}: {
  title: string;
  children?: ReactNode;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
  busy?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title">{title}</h2>
        {children && <div className="dialog-body">{children}</div>}
        <div className="dialog-actions">
          <button className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button className={danger ? "danger" : ""} onClick={onConfirm} disabled={busy} autoFocus>
            {busy ? "…" : confirm}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Highlights case-insensitive matches of q in text. */
export function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"));
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
    </>
  );
}

export function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 2500);
    return () => clearTimeout(t);
  }, [message, onDone]);
  return (
    <div className="toast" role="status">
      {message}
    </div>
  );
}

export function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

const ICONS = {
  back: <path d="M15 18l-6-6 6-6" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  comment: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.6A8 8 0 1 1 21 12z" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
  close: <path d="M18 6L6 18M6 6l12 12" />,
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="M21 16l-5-5L5 20" />
    </>
  ),
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  bold: <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" />,
  italic: <path d="M14 5h-4M14 19h-4M14 5l-4 14" />,
  strike: <path d="M5 12h14M16 6.5C15 5.5 13.6 5 12 5c-2.5 0-4 1.3-4 3 0 1.5 1 2.4 3 3M8 17.5c1 1 2.4 1.5 4 1.5 2.5 0 4-1.3 4-3 0-.8-.3-1.5-.9-2" />,
  h2: <path d="M4 6v12M12 6v12M4 12h8M16 10a2.5 2.5 0 1 1 4 2l-4 6h5" />,
  h3: <path d="M4 6v12M12 6v12M4 12h8M16 7h4l-2.5 4a2.6 2.6 0 1 1-2 4.5" />,
  ul: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  ol: <path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M4 14.5a1.5 1.5 0 1 1 2.6 1L4 19h3" />,
  quote: <path d="M7 7h3v6H6v-2a4 4 0 0 1 1-4zM15 7h3v6h-4v-2a4 4 0 0 1 1-4zM6 13v4M14 13v4" />,
  code: <path d="M8 8l-4 4 4 4M16 8l4 4-4 4" />,
  hr: <path d="M4 12h16" />,
  undo: <path d="M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />,
  check: <path d="M5 12l5 5L20 7" />,
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a1 1 0 0 1 1-1h10" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" />,
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 7l9 6 9-6" />
    </>
  ),
};
