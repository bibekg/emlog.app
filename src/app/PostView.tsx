import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  buildTextIndex,
  findAnchor,
  makeAnchor,
  posToTextOffset,
  readingMinutes,
  textOffsetToPos,
  type Anchor,
} from "../shared/content";
import { editorExtensions } from "../shared/schema";
import { api, type Comment, type Post, type Reaction, type User } from "./api";
import { PostMenu, VisibilityControl } from "./post-actions";
import { linkTo } from "./router";
import { Avatar, Dialog, formatDate, Icon, ReactionPicker, Reactions, StateBadge, timeAgo, useLoad } from "./ui";

// ---------------------------------------------------------------------------
// Highlights: ProseMirror decorations, never marks in the document
// ---------------------------------------------------------------------------

type Highlight = { id: string; from: number; to: number; active: boolean; pending?: boolean };
const hlKey = new PluginKey<DecorationSet>("comment-highlights");

const CommentHighlights = Extension.create({
  name: "commentHighlights",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: hlKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, set) => (tr.getMeta(hlKey) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc),
        },
        props: { decorations: (state) => hlKey.getState(state) },
      }),
    ];
  },
});

function useIsNarrow() {
  const q = "(max-width: 999px)";
  const [narrow, setNarrow] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function PostView({ id, user }: { id: string; user: User }) {
  const [state, , setData] = useLoad(async () => {
    const { post } = await api.post(id);
    const { comments } = post.state === "draft" ? { comments: [] as Comment[] } : await api.comments(id);
    return { post, comments };
  }, [id]);

  if (state.status === "loading") return <p className="muted empty">Loading…</p>;
  if (state.status === "error") {
    return (
      <p className="error empty">{state.message === "not found" ? "This post doesn't exist, or isn't shared with you." : state.message}</p>
    );
  }
  return (
    <Reader
      key={id}
      post={state.data.post}
      comments={state.data.comments}
      user={user}
      setPost={(post) => setData({ ...state.data, post })}
      setComments={(comments) => setData({ ...state.data, comments })}
    />
  );
}

type Active = { kind: "thread"; id: string } | { kind: "new"; anchor: Anchor } | null;

function Reader({
  post,
  comments,
  user,
  setPost,
  setComments,
}: {
  post: Post;
  comments: Comment[];
  user: User;
  setPost: (p: Post) => void;
  setComments: (c: Comment[]) => void;
}) {
  const narrow = useIsNarrow();
  const [active, setActive] = useState<Active>(null);
  const [selection, setSelection] = useState<{ anchor: Anchor; rect: DOMRect } | null>(null);

  const index = useMemo(() => buildTextIndex(post.body_json), [post.body_json]);
  const roots = useMemo(() => comments.filter((c) => !c.parent_id), [comments]);
  const repliesOf = useCallback((rootId: string) => comments.filter((c) => c.parent_id === rootId), [comments]);

  // Re-anchor every inline thread against the current text.
  const { inline, postLevel, orphaned } = useMemo(() => {
    const inline: { root: Comment; from: number; to: number; start: number }[] = [];
    const orphaned: Comment[] = [];
    const postLevel: Comment[] = [];
    for (const root of roots) {
      if (!root.anchor) {
        postLevel.push(root);
        continue;
      }
      const range = findAnchor(index.text, root.anchor);
      const from = range && textOffsetToPos(index, range.start, "start");
      const to = range && textOffsetToPos(index, range.end, "end");
      if (range && from != null && to != null) inline.push({ root, from, to, start: range.start });
      else orphaned.push(root);
    }
    inline.sort((a, b) => a.start - b.start);
    return { inline, postLevel, orphaned };
  }, [roots, index]);

  const editor = useEditor({
    editable: false,
    extensions: [...editorExtensions(), CommentHighlights],
    content: post.body_json,
    editorProps: { attributes: { class: "prose" } },
  });

  // Draw highlights (and the pending selection while composing).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const hls: Highlight[] = inline.map((t) => ({
      id: t.root.id,
      from: t.from,
      to: t.to,
      active: active?.kind === "thread" && active.id === t.root.id,
    }));
    if (active?.kind === "new") {
      const r = findAnchor(index.text, active.anchor);
      const from = r && textOffsetToPos(index, r.start, "start");
      const to = r && textOffsetToPos(index, r.end, "end");
      if (from != null && to != null) hls.push({ id: "new", from, to, active: true, pending: true });
    }
    const decos = hls.map((h) =>
      Decoration.inline(h.from, h.to, {
        class: `hl${h.active ? " active" : ""}${h.pending ? " pending" : ""}`,
        "data-thread": h.id,
      }),
    );
    editor.view.dispatch(editor.state.tr.setMeta(hlKey, DecorationSet.create(editor.state.doc, decos)));
  }, [editor, inline, active, index]);

  // Tap a highlight to open its thread.
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    const onClick = (e: MouseEvent) => {
      if (document.getSelection()?.isCollapsed === false) return;
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-thread]");
      if (el?.dataset.thread && el.dataset.thread !== "new") setActive({ kind: "thread", id: el.dataset.thread });
    };
    dom.addEventListener("click", onClick);
    return () => dom.removeEventListener("click", onClick);
  }, [editor]);

  // Selecting text offers "Comment".
  useEffect(() => {
    if (!editor || !post.can_comment) return;
    const onSel = () => {
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return setSelection(null);
      const range = sel.getRangeAt(0);
      if (!editor.view.dom.contains(range.commonAncestorContainer)) return setSelection(null);
      try {
        const from = editor.view.posAtDOM(range.startContainer, range.startOffset);
        const to = editor.view.posAtDOM(range.endContainer, range.endOffset);
        const anchor = makeAnchor(index.text, posToTextOffset(index, from), posToTextOffset(index, to));
        setSelection(anchor ? { anchor, rect: range.getBoundingClientRect() } : null);
      } catch {
        setSelection(null);
      }
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [editor, index, post.can_comment]);

  // Deep links from emails and search: #comment-<id>.
  useEffect(() => {
    const m = location.hash.match(/^#comment-(.+)$/);
    if (!m) return;
    const target = comments.find((c) => c.id === m[1]);
    const rootId = target?.parent_id ?? target?.id;
    if (!rootId) return;
    if (inline.some((t) => t.root.id === rootId)) {
      setActive({ kind: "thread", id: rootId });
      setTimeout(() => document.querySelector(`[data-thread="${rootId}"]`)?.scrollIntoView({ block: "center" }), 50);
    } else {
      setTimeout(() => document.getElementById(`comment-${rootId}`)?.scrollIntoView({ block: "center" }), 50);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- mutations ---------------------------------------------------------------

  const patchComment = (id: string, patch: Partial<Comment>) => setComments(comments.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const actions: ThreadActions = {
    user,
    canComment: post.can_comment,
    reply: async (rootId, body) => {
      const { comment } = await api.addComment(post.id, { body, parent_id: rootId });
      setComments([...comments, comment]);
    },
    edit: async (id, body) => {
      const res = await api.editComment(id, body);
      patchComment(id, { body: res.body, edited_at: res.edited_at });
    },
    remove: async (id) => {
      await api.deleteComment(id);
      const hasReplies = comments.some((c) => c.parent_id === id && !c.deleted);
      setComments(hasReplies ? comments.map((c) => (c.id === id ? { ...c, deleted: true, body: "" } : c)) : comments.filter((c) => c.id !== id));
      if (active?.kind === "thread" && active.id === id && !hasReplies) setActive(null);
    },
    react: async (id, emoji) => {
      const { reactions } = await api.react("comment", id, emoji);
      patchComment(id, { reactions });
    },
  };

  async function startThread(anchor: Anchor | undefined, body: string) {
    const { comment } = await api.addComment(post.id, { body, anchor });
    setComments([...comments, comment]);
    if (anchor) setActive({ kind: "thread", id: comment.id });
  }

  function beginComment() {
    if (!selection) return;
    setActive({ kind: "new", anchor: selection.anchor });
    document.getSelection()?.removeAllRanges();
    setSelection(null);
  }

  const reactToPost = async (emoji: string) => {
    const { reactions } = await api.react("post", post.id, emoji);
    setPost({ ...post, reactions: reactions as Reaction[] });
  };

  // --- render --------------------------------------------------------------------

  const edited = post.shared_at && post.updated_at - post.shared_at > 60_000 ? post.updated_at : null;
  const activeThread = active?.kind === "thread" ? roots.find((r) => r.id === active.id) : undefined;
  const isMine = post.author.id === user.id;

  const panel =
    active?.kind === "new" ? (
      <div className="thread">
        <blockquote className="thread-quote">{active.anchor.quote}</blockquote>
        <Composer
          autoFocus
          placeholder="Add a comment…"
          onCancel={() => setActive(null)}
          onSubmit={(body) => startThread(active.anchor, body)}
        />
      </div>
    ) : activeThread ? (
      <Thread root={activeThread} replies={repliesOf(activeThread.id)} quote={activeThread.anchor?.quote} actions={actions} />
    ) : null;

  return (
    <div className={`reader${!narrow ? " with-panel" : ""}`}>
      <article className="post">
        <header>
          <div className="meta">
            <Avatar author={post.author} size={24} />
            <span>{isMine ? "You" : post.author.display_name}</span>
            <span aria-hidden="true">·</span>
            <span>{formatDate(post.shared_at ?? post.created_at)}</span>
            <span aria-hidden="true">·</span>
            <span>{readingMinutes(post.body_text)} min read</span>
            {post.state !== "shared" && <StateBadge state={post.state} />}
            {edited && <span className="edited">edited {formatDate(edited, true)}</span>}
          </div>
          <h1>{post.title || "Untitled"}</h1>
          <div className="post-actions">
            {post.can_edit && (
              <>
                <a className="button secondary small" {...linkTo(`/app/posts/${post.id}/edit`)}>
                  <Icon name="edit" size={15} /> Edit
                </a>
                <VisibilityControl post={post} onChange={(c) => setPost({ ...post, ...c, can_comment: c.state !== "draft" })} />
              </>
            )}
            <PostMenu post={post} authorUsername={post.author.username} />
          </div>
        </header>

        {post.state === "draft" && (
          <div className="banner">Only you can see this draft. Share it to read it together and comment.</div>
        )}

        <EditorContent editor={editor} />

        {post.can_comment && (
          <div className="post-reactions">
            <Reactions reactions={post.reactions} onToggle={reactToPost} />
          </div>
        )}

        {post.can_comment && (
          <section className="discussion" aria-label="Comments">
            <h2>Comments</h2>
            {postLevel.map((root) => (
              <Thread key={root.id} root={root} replies={repliesOf(root.id)} actions={actions} inline />
            ))}
            <Composer placeholder="Comment on the whole post…" onSubmit={(body) => startThread(undefined, body)} />
            <p className="hint muted">Or select any passage above to comment on it.</p>
          </section>
        )}

        {orphaned.length > 0 && (
          <section className="discussion earlier" aria-label="Earlier comments">
            <h2>Earlier comments</h2>
            <p className="hint muted">The passages these were about have since been edited.</p>
            {orphaned.map((root) => (
              <Thread key={root.id} root={root} replies={repliesOf(root.id)} quote={root.anchor?.quote} actions={actions} inline orphan />
            ))}
          </section>
        )}
      </article>

      {post.can_comment && !narrow && (
        <aside className="side-panel" aria-label="Comment thread">
          {panel ? (
            <>
              <button className="icon-btn close" aria-label="Close thread" onClick={() => setActive(null)}>
                <Icon name="close" />
              </button>
              {panel}
            </>
          ) : (
            <ThreadIndex
              threads={inline.map((t) => ({ root: t.root, count: 1 + repliesOf(t.root.id).filter((r) => !r.deleted).length }))}
              onOpen={(id) => {
                setActive({ kind: "thread", id });
                document.querySelector(`[data-thread="${id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
              }}
            />
          )}
        </aside>
      )}

      {post.can_comment && narrow && panel && (
        <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setActive(null)}>
          <div className="sheet" role="dialog" aria-label="Comment thread">
            <div className="sheet-handle" />
            <button className="icon-btn close" aria-label="Close thread" onClick={() => setActive(null)}>
              <Icon name="close" />
            </button>
            {panel}
          </div>
        </div>
      )}

      {selection &&
        createPortal(
          narrow ? (
            <div className="select-bar">
              <button onMouseDown={(e) => e.preventDefault()} onClick={beginComment}>
                <Icon name="comment" size={16} /> Comment on selection
              </button>
            </div>
          ) : (
            <button
              className="select-pop"
              style={{
                top: selection.rect.top + window.scrollY - 44,
                left: selection.rect.left + window.scrollX + selection.rect.width / 2,
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={beginComment}
            >
              <Icon name="comment" size={15} /> Comment
            </button>
          ),
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

type ThreadActions = {
  user: User;
  canComment: boolean;
  reply: (rootId: string, body: string) => Promise<void>;
  edit: (id: string, body: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  react: (id: string, emoji: string) => Promise<void>;
};

function ThreadIndex({ threads, onOpen }: { threads: { root: Comment; count: number }[]; onOpen: (id: string) => void }) {
  if (threads.length === 0) {
    return (
      <div className="panel-empty muted">
        <Icon name="comment" size={20} />
        <p>Select any passage to comment on it.</p>
      </div>
    );
  }
  return (
    <div className="thread-index">
      <h3>On this post</h3>
      {threads.map(({ root, count }) => (
        <button key={root.id} className="thread-link" onClick={() => onOpen(root.id)}>
          <span className="q">“{root.anchor?.quote}”</span>
          <span className="who">
            {root.deleted ? "Deleted comment" : `${root.author.display_name}: ${root.body}`}
          </span>
          <span className="count muted">
            {count} comment{count === 1 ? "" : "s"}
          </span>
        </button>
      ))}
    </div>
  );
}

function Thread({
  root,
  replies,
  quote,
  actions,
  inline,
  orphan,
}: {
  root: Comment;
  replies: Comment[];
  quote?: string;
  actions: ThreadActions;
  inline?: boolean;
  orphan?: boolean;
}) {
  const [replying, setReplying] = useState(!inline);
  return (
    <div className={`thread${inline ? " inline" : ""}`} id={`comment-${root.id}`}>
      {quote && <blockquote className={`thread-quote${orphan ? " orphan" : ""}`}>{quote}</blockquote>}
      <CommentItem comment={root} actions={actions} />
      {replies.map((r) => (
        <CommentItem key={r.id} comment={r} actions={actions} reply />
      ))}
      {actions.canComment &&
        (replying ? (
          <Composer placeholder="Reply…" onSubmit={(body) => actions.reply(root.id, body)} onCancel={inline ? () => setReplying(false) : undefined} />
        ) : (
          <button className="link reply-link" onClick={() => setReplying(true)}>
            Reply
          </button>
        ))}
    </div>
  );
}

function CommentItem({ comment, actions, reply }: { comment: Comment; actions: ThreadActions; reply?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (comment.deleted) {
    return (
      <div className={`comment${reply ? " reply" : ""} deleted`} id={`comment-${comment.id}`}>
        <p className="muted">
          <em>Deleted comment</em>
        </p>
      </div>
    );
  }
  return (
    <div className={`comment${reply ? " reply" : ""}`} id={reply ? `comment-${comment.id}` : undefined}>
      <div className="comment-head">
        <Avatar author={comment.author} size={22} />
        <strong>{comment.mine ? "You" : comment.author.display_name}</strong>
        <span className="muted" title={new Date(comment.created_at).toLocaleString()}>
          {timeAgo(comment.created_at)}
        </span>
        {comment.edited_at && <span className="muted">· edited</span>}
        {comment.mine && !editing && (
          <span className="comment-tools">
            <button className="link" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button className="link" onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          </span>
        )}
        {actions.canComment && <ReactionPicker onPick={(e) => void actions.react(comment.id, e)} />}
      </div>
      {editing ? (
        <Composer
          autoFocus
          initial={comment.body}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (body) => {
            await actions.edit(comment.id, body);
            setEditing(false);
          }}
        />
      ) : (
        <p className="comment-body">{comment.body}</p>
      )}
      <Reactions compact picker={false} reactions={comment.reactions} onToggle={(e) => void actions.react(comment.id, e)} disabled={!actions.canComment} />
      {confirmDelete && (
        <Dialog
          title="Delete this comment?"
          confirm="Delete"
          danger
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            setConfirmDelete(false);
            await actions.remove(comment.id);
          }}
        />
      )}
    </div>
  );
}

function Composer({
  onSubmit,
  onCancel,
  placeholder,
  initial = "",
  submitLabel = "Send",
  autoFocus,
}: {
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
  placeholder?: string;
  initial?: string;
  submitLabel?: string;
  autoFocus?: boolean;
}) {
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [body]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body.trim());
      setBody("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="composer" onSubmit={submit}>
      <textarea
        ref={ref}
        rows={1}
        value={body}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
          if (e.key === "Escape" && onCancel) onCancel();
        }}
      />
      {error && <p className="error small">{error}</p>}
      <div className="composer-actions">
        {onCancel && (
          <button type="button" className="secondary small" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="small" disabled={!body.trim() || busy}>
          {busy ? "Sending…" : submitLabel}
        </button>
      </div>
    </form>
  );
}
