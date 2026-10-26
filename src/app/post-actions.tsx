import { useEffect, useRef, useState } from "react";
import { api, type Post, type PostState } from "./api";
import { navigate } from "./router";
import { Dialog, Icon, STATE_INFO, Toast } from "./ui";

type Change = { state: PostState; shared_at: number | null; published_at: number | null; slug: string };

function explain(post: Pick<Post, "state" | "shared_at" | "published_at">, to: PostState): { title: string; body: string; confirm: string } {
  if (to === "shared" && post.state === "draft") {
    return post.shared_at
      ? { title: "Share again?", body: "Your co-author will see it in their feed again. (They were already emailed the first time.)", confirm: "Share" }
      : { title: "Share with your co-author?", body: "They'll see it in their feed and get an email right away. You can both comment on it.", confirm: "Share" };
  }
  if (to === "public") {
    return post.published_at
      ? { title: "Make public again?", body: "It goes back on the public site. Subscribers already got the email the first time, so they won't get another.", confirm: "Make public" }
      : {
          title: "Publish publicly?",
          body: "It appears on the public site with its comments, and is emailed to every subscriber right away. Emails can't be recalled.",
          confirm: "Publish",
        };
  }
  if (to === "shared") {
    return { title: "Remove from the public site?", body: "It stays shared with your co-author. Emails already sent can't be recalled.", confirm: "Unpublish" };
  }
  return {
    title: "Move back to drafts?",
    body: "Your co-author won't see it anymore. Comments are kept and come back if you share it again.",
    confirm: "Move to drafts",
  };
}

export function VisibilityControl({
  post,
  onChange,
  beforeChange,
}: {
  post: Pick<Post, "id" | "state" | "shared_at" | "published_at" | "title">;
  onChange: (c: Change) => void;
  beforeChange?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<PostState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function apply() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await beforeChange?.();
      const res = await api.setState(post.id, pending);
      onChange(res);
      setPending(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  const info = pending && explain(post, pending);
  return (
    <div className="visibility" ref={ref}>
      <button className={`vis-btn ${post.state}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        {post.state === "public" && <Icon name="globe" size={14} />}
        {STATE_INFO[post.state].label}
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <div className="menu" role="menu">
          {(["draft", "shared", "public"] as PostState[]).map((s) => (
            <button
              key={s}
              role="menuitemradio"
              aria-checked={post.state === s}
              className={post.state === s ? "current" : ""}
              onClick={() => {
                setOpen(false);
                if (s !== post.state) setPending(s);
              }}
            >
              <span className="menu-label">{STATE_INFO[s].label}</span>
              <span className="menu-detail">{STATE_INFO[s].detail}</span>
            </button>
          ))}
        </div>
      )}
      {info && (
        <Dialog title={info.title} confirm={info.confirm} onConfirm={apply} onCancel={() => setPending(null)} busy={busy}>
          <p>{info.body}</p>
          {error && <p className="error">{error}</p>}
        </Dialog>
      )}
    </div>
  );
}

/** Export, copy, public link and delete. */
export function PostMenu({ post, authorUsername }: { post: Pick<Post, "id" | "state" | "slug" | "shared_at" | "can_edit">; authorUsername: string }) {
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function copyMarkdown() {
    setOpen(false);
    try {
      await navigator.clipboard.writeText(await api.markdown(post.id));
      setToast("Copied as Markdown");
    } catch {
      setToast("Couldn't copy. Try again.");
    }
  }

  async function copyLink() {
    setOpen(false);
    await navigator.clipboard.writeText(`${location.origin}/posts/${authorUsername}/${post.slug}`).catch(() => {});
    setToast("Public link copied");
  }

  return (
    <div className="post-menu" ref={ref}>
      <button className="icon-btn" aria-label="More" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="menu right" role="menu">
          <a role="menuitem" href={`/api/posts/${post.id}/export`} onClick={() => setOpen(false)}>
            <Icon name="download" size={16} /> Download .zip
          </a>
          <button role="menuitem" onClick={copyMarkdown}>
            <Icon name="copy" size={16} /> Copy as Markdown
          </button>
          {post.state === "public" && (
            <>
              <a role="menuitem" href={`/posts/${authorUsername}/${post.slug}`} target="_blank" rel="noreferrer">
                <Icon name="globe" size={16} /> View public page
              </a>
              <button role="menuitem" onClick={copyLink}>
                <Icon name="link" size={16} /> Copy public link
              </button>
            </>
          )}
          {post.can_edit && post.state === "draft" && !post.shared_at && (
            <button role="menuitem" className="danger" onClick={() => { setOpen(false); setConfirmDelete(true); }}>
              <Icon name="trash" size={16} /> Delete draft
            </button>
          )}
        </div>
      )}
      {confirmDelete && (
        <Dialog
          title="Delete this draft?"
          confirm="Delete"
          danger
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            await api.deletePost(post.id).catch(() => {});
            navigate("/app/drafts", { replace: true });
          }}
        >
          <p>This can't be undone.</p>
        </Dialog>
      )}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}
