import { useEffect, useState, type ChangeEvent } from "react";
import { api, type OutboxEmail, type PostSummary, type SearchResults, type User } from "./api";
import { prepareImage, uploadImage } from "./images";
import { linkTo, navigate } from "./router";
import { useTheme, type ThemeChoice } from "./theme";
import { Avatar, formatDate, Highlight, Icon, StateBadge, Status, timeAgo, useLoad } from "./ui";

function PostList({ posts, empty, me, editLinks }: { posts: PostSummary[]; empty: React.ReactNode; me: User; editLinks?: boolean }) {
  if (posts.length === 0) return <div className="muted empty">{empty}</div>;
  return (
    <ul className="post-list">
      {posts.map((post) => {
        const href = editLinks ? `/app/posts/${post.id}/edit` : `/app/posts/${post.id}`;
        const mine = post.author.id === me.id;
        return (
          <li key={post.id}>
            <a className={`post-card${post.unread ? " unread" : ""}`} {...linkTo(href)}>
              <div className="meta">
                <Avatar author={post.author} size={22} />
                <span>{mine ? "You" : post.author.display_name}</span>
                <span aria-hidden="true">·</span>
                <span>{editLinks ? `Edited ${timeAgo(post.updated_at)}` : formatDate(post.shared_at ?? post.created_at)}</span>
                {post.state === "public" && <StateBadge state="public" />}
                {post.unread && <span className="unread-dot" aria-label="Unread" />}
              </div>
              <h2>{post.title || "Untitled"}</h2>
              {post.excerpt && <p className="excerpt">{post.excerpt}</p>}
              {!editLinks && post.comment_count > 0 && (
                <span className="comments-count muted">
                  <Icon name="comment" size={14} /> {post.comment_count}
                </span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function Feed({ user }: { user: User }) {
  const [state] = useLoad(() => api.feed(), []);
  if (state.status !== "ok") return <Status state={state} />;
  const unread = state.data.posts.filter((p) => p.unread).length;
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">Feed</h1>
        {unread > 0 && <span className="muted">{unread} unread</span>}
      </div>
      <PostList
        me={user}
        posts={state.data.posts}
        empty={
          <>
            <p>Nothing shared yet.</p>
            <a className="button small" {...linkTo("/app/new")}>
              Write the first post
            </a>
          </>
        }
      />
    </>
  );
}

export function Drafts({ user }: { user: User }) {
  const [state] = useLoad(() => api.drafts(), []);
  if (state.status !== "ok") return <Status state={state} />;
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">My drafts</h1>
        <span className="muted">Only you can see these</span>
      </div>
      <PostList me={user} posts={state.data.posts} editLinks empty={<p>No drafts. Start one with “New post”.</p>} />
    </>
  );
}

export function Search() {
  const initial = new URLSearchParams(location.search).get("q") ?? "";
  const [q, setQ] = useState(initial);
  const [results, setResults] = useState<SearchResults | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const query = q.trim();
    history.replaceState(null, "", query ? `/app/search?q=${encodeURIComponent(query)}` : "/app/search");
    if (query.length < 2) {
      setResults(null);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      api
        .search(query)
        .then(setResults)
        .catch(() => setResults(null))
        .finally(() => setBusy(false));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const query = results?.q ?? "";
  const nothing = results && results.posts.length === 0 && results.comments.length === 0;
  return (
    <>
      <div className="search-box">
        <Icon name="search" />
        <input type="search" autoFocus placeholder="Search posts and comments" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
      </div>
      {busy && !results && <p className="muted empty">Searching…</p>}
      {nothing && <p className="muted empty">Nothing matches “{query}”.</p>}
      {results && results.posts.length > 0 && (
        <section className="results">
          <h2>Posts</h2>
          {results.posts.map((p) => (
            <a key={p.id} className="result" {...linkTo(p.state === "draft" ? `/app/posts/${p.id}/edit` : `/app/posts/${p.id}`)}>
              <div className="meta">
                <span>{p.author}</span>
                {p.state !== "shared" && <StateBadge state={p.state} />}
              </div>
              <h3>
                <Highlight text={p.title || "Untitled"} q={query} />
              </h3>
              <p>
                <Highlight text={p.snippet} q={query} />
              </p>
            </a>
          ))}
        </section>
      )}
      {results && results.comments.length > 0 && (
        <section className="results">
          <h2>Comments</h2>
          {results.comments.map((c) => (
            <a key={c.id} className="result" {...linkTo(`/app/posts/${c.post_id}#comment-${c.id}`)}>
              <div className="meta">
                <span>{c.author}</span>
                <span>on</span>
                <span>{c.post_title || "Untitled"}</span>
              </div>
              <p>
                <Highlight text={c.snippet} q={query} />
              </p>
            </a>
          ))}
        </section>
      )}
    </>
  );
}

export function Settings({ user, onUser }: { user: User; onUser: (u: User) => void }) {
  const [name, setName] = useState(user.display_name);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [theme, setTheme] = useTheme();

  async function saveName() {
    setError(null);
    try {
      const { user: u } = await api.updateMe({ display_name: name });
      onUser(u);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    }
  }

  async function onAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const prepared = await prepareImage(file, 512);
      const { id } = await uploadImage(prepared, null, () => {});
      const { user: u } = await api.updateMe({ avatar_image_id: id });
      onUser(u);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="settings">
      <h1 className="page-title">Settings</h1>

      <section>
        <h2>Profile</h2>
        <div className="avatar-row">
          <Avatar author={user} size={64} />
          <label className="button secondary small">
            {uploading ? "Uploading…" : "Change photo"}
            <input type="file" accept="image/*,.heic,.heif" hidden onChange={onAvatar} />
          </label>
          {user.avatar_image_id && (
            <button className="link" onClick={async () => onUser((await api.updateMe({ avatar_image_id: null })).user)}>
              Remove
            </button>
          )}
        </div>
        <label htmlFor="name">Display name</label>
        <div className="row">
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          <button className="small" onClick={saveName} disabled={!name.trim() || name === user.display_name}>
            {saved ? "Saved" : "Save"}
          </button>
        </div>
        <p className="muted small">
          Signed in as {user.email}. Your public posts live at /posts/{user.username}/….
        </p>
        {error && <p className="error">{error}</p>}
      </section>

      <section>
        <h2>Appearance</h2>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {(["system", "light", "dark"] as ThemeChoice[]).map((t) => (
            <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? "on" : ""} onClick={() => setTheme(t)}>
              {t === "system" ? "System" : t === "light" ? "Light" : "Dark"}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2>Backup</h2>
        <p className="muted">Every post you can see, with images and comments, as Markdown in a zip.</p>
        <a className="button secondary small" href="/api/export/archive">
          <Icon name="download" size={15} /> Download everything
        </a>
      </section>
    </div>
  );
}

/** Local dev only: every email the app would have sent. */
export function Outbox() {
  const [state, reload] = useLoad(() => api.outbox(), []);
  const [open, setOpen] = useState<OutboxEmail | null>(null);
  const [note, setNote] = useState<string | null>(null);

  if (state.status === "error") return <p className="error empty">The outbox only works in local dev (DEV_MODE=true).</p>;
  if (state.status !== "ok") return <Status state={state} />;
  const emails = state.data.emails;

  return (
    <div className="outbox">
      <div className="page-head">
        <h1 className="page-title">Outbox</h1>
        <span className="muted">Emails the app sent in dev</span>
      </div>
      <div className="row">
        <button
          className="small"
          onClick={async () => {
            const r = await api.runDigest();
            setNote(r.sent ? `Sent ${r.sent} digest${r.sent === 1 ? "" : "s"}.` : r.pending ? "Nothing to send (comments were deleted or on drafts)." : "No unsent comments.");
            reload();
          }}
        >
          Send comment digests now
        </button>
        <button className="secondary small" onClick={async () => { await api.clearOutbox(); setOpen(null); reload(); }}>
          Clear
        </button>
        <button className="secondary small" onClick={reload}>
          Refresh
        </button>
      </div>
      {note && <p className="muted">{note}</p>}
      {emails.length === 0 ? (
        <p className="muted empty">No emails yet. Share a post, publish one, comment, or sign in to see them here.</p>
      ) : (
        <div className={`outbox-grid${open ? " has-open" : ""}`}>
          <ul className="outbox-list">
            {emails.map((m) => (
              <li key={m.id}>
                <button className={open?.id === m.id ? "on" : ""} onClick={() => setOpen(m)}>
                  <span className="subject">{m.subject}</span>
                  <span className="muted small">
                    to {m.to_addr} · {timeAgo(m.created_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {open && (
            <div className="outbox-view">
              <button className="link" onClick={() => setOpen(null)}>
                Close
              </button>
              <iframe title={open.subject} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={open.html.replace("<html>", '<html><head><base target="_blank"></head>')} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function NotFound() {
  return (
    <div className="empty">
      <p className="muted">Nothing here.</p>
      <button className="link" onClick={() => navigate("/app")}>
        Back to the feed
      </button>
    </div>
  );
}
