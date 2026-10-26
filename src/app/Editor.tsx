import { type AnyExtension, type Editor as TiptapEditor } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { wordCount, type DocNode } from "../shared/content";
import { editorExtensions, ImageNode } from "../shared/schema";
import { ApiError, api, type Post, type User } from "./api";
import { isImageFile, prepareImage, uploadImage, type Prepared } from "./images";
import { VisibilityControl } from "./post-actions";
import { linkTo, navigate } from "./router";
import { Icon, useLoad } from "./ui";

// ---------------------------------------------------------------------------
// Upload state, shared between the editor and image node views
// ---------------------------------------------------------------------------

type Upload = { preview?: string; progress: number; error?: string; retry?: () => void };
const uploads = new Map<string, Upload>();
const uploadListeners = new Set<() => void>();
let uploadVersion = 0;

function setUpload(key: string, patch: Partial<Upload> | null) {
  if (patch === null) uploads.delete(key);
  else uploads.set(key, { ...(uploads.get(key) ?? { progress: 0 }), ...patch });
  uploadVersion++;
  uploadListeners.forEach((l) => l());
}

function useUpload(key: string | null): Upload | undefined {
  useSyncExternalStore(
    (cb) => {
      uploadListeners.add(cb);
      return () => uploadListeners.delete(cb);
    },
    () => uploadVersion,
  );
  return key ? uploads.get(key) : undefined;
}

function pendingUploads(): number {
  return [...uploads.values()].filter((u) => !u.error).length;
}

// ---------------------------------------------------------------------------
// Image node view (editing)
// ---------------------------------------------------------------------------

function ImageView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { id, alt, caption, uploadKey } = node.attrs as { id: string | null; alt: string; caption: string; uploadKey: string | null };
  const upload = useUpload(uploadKey);
  const src = id ? `/img/${id}` : upload?.preview;
  const uploading = !id && upload && !upload.error;

  return (
    <NodeViewWrapper as="figure" className={`img-node${selected ? " selected" : ""}`} data-drag-handle>
      <div className="img-frame">
        {src ? <img src={src} alt={alt} draggable={false} /> : <div className="img-missing">{upload ? "Preparing…" : "This image didn't finish uploading."}</div>}
        {uploading && (
          <div className="img-progress" aria-label="Uploading">
            <div style={{ width: `${Math.round((upload.progress || 0.03) * 100)}%` }} />
          </div>
        )}
        {(upload?.error || (!id && !upload)) && (
          <div className="img-error">
            {upload?.error && <span>{upload.error}</span>}
            {upload?.retry && (
              <button type="button" onClick={upload.retry}>
                Retry
              </button>
            )}
            <button type="button" onClick={deleteNode}>
              Remove
            </button>
          </div>
        )}
      </div>
      <input
        className="caption-input"
        placeholder="Add a caption"
        value={caption}
        onChange={(e) => updateAttributes({ caption: e.target.value })}
      />
      {selected && (
        <input
          className="alt-input"
          placeholder="Alt text (describe the image for screen readers)"
          value={alt}
          onChange={(e) => updateAttributes({ alt: e.target.value })}
        />
      )}
    </NodeViewWrapper>
  );
}

const EditableImage = ImageNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ImageView, {
      // Let caption/alt inputs and buttons handle their own events.
      stopEvent: ({ event }) => /^(INPUT|BUTTON)$/.test((event.target as HTMLElement).tagName),
    });
  },
});

function extensions(): AnyExtension[] {
  return [
    ...editorExtensions().filter((e) => e.name !== "image"),
    EditableImage,
    Placeholder.configure({ placeholder: "Write something…" }),
  ];
}

// ---------------------------------------------------------------------------
// Toolbar (pinned above the on-screen keyboard on phones)
// ---------------------------------------------------------------------------

/** Distance from the layout viewport's bottom to the visual viewport's bottom (the keyboard). */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
}

function Toolbar({ editor, onPickImages }: { editor: TiptapEditor; onPickImages: () => void }) {
  const inset = useKeyboardInset();
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState("");
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      link: e.isActive("link"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      ul: e.isActive("bulletList"),
      ol: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      code: e.isActive("codeBlock"),
      canUndo: e.can().undo(),
    }),
  });

  const btn = (name: Parameters<typeof Icon>[0]["name"], label: string, active: boolean, run: () => void, disabled = false) => (
    <button
      type="button"
      className={`tb${active ? " on" : ""}`}
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      // Keep focus (and the keyboard) in the editor.
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      <Icon name={name} />
    </button>
  );

  function openLink() {
    setHref((editor.getAttributes("link").href as string) ?? "");
    setLinkOpen(true);
  }
  function applyLink() {
    const chain = editor.chain().focus().extendMarkRange("link");
    if (href.trim()) chain.setLink({ href: href.trim() }).run();
    else chain.unsetLink().run();
    setLinkOpen(false);
  }

  return (
    <div className="toolbar" style={{ ["--kb" as string]: `${inset}px` }} role="toolbar" aria-label="Formatting">
      {linkOpen ? (
        <form
          className="link-form"
          onSubmit={(e) => {
            e.preventDefault();
            applyLink();
          }}
        >
          <input autoFocus type="url" inputMode="url" placeholder="https://" value={href} onChange={(e) => setHref(e.target.value)} />
          <button type="submit">Apply</button>
          {s.link && (
            <button type="button" className="secondary" onClick={() => { setHref(""); editor.chain().focus().extendMarkRange("link").unsetLink().run(); setLinkOpen(false); }}>
              Remove
            </button>
          )}
          <button type="button" className="secondary" onClick={() => setLinkOpen(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="tb-scroll">
          {btn("bold", "Bold", s.bold, () => editor.chain().focus().toggleBold().run())}
          {btn("italic", "Italic", s.italic, () => editor.chain().focus().toggleItalic().run())}
          {btn("strike", "Strikethrough", s.strike, () => editor.chain().focus().toggleStrike().run())}
          {btn("link", "Link", s.link, openLink)}
          <span className="tb-sep" />
          {btn("h2", "Heading", s.h2, () => editor.chain().focus().toggleHeading({ level: 2 }).run())}
          {btn("h3", "Subheading", s.h3, () => editor.chain().focus().toggleHeading({ level: 3 }).run())}
          {btn("ul", "Bulleted list", s.ul, () => editor.chain().focus().toggleBulletList().run())}
          {btn("ol", "Numbered list", s.ol, () => editor.chain().focus().toggleOrderedList().run())}
          {btn("quote", "Quote", s.quote, () => editor.chain().focus().toggleBlockquote().run())}
          {btn("code", "Code block", s.code, () => editor.chain().focus().toggleCodeBlock().run())}
          {btn("hr", "Divider", false, () => editor.chain().focus().setHorizontalRule().run())}
          <span className="tb-sep" />
          {btn("image", "Add images", false, onPickImages)}
          {btn("undo", "Undo", false, () => editor.chain().focus().undo().run(), !s.canUndo)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The editor page
// ---------------------------------------------------------------------------

type SaveStatus = "saved" | "saving" | "unsaved" | "offline" | "conflict";
type Conflict = { title: string; body_json: DocNode; rev: number; updated_at: number };

export function EditorPage({ id, user }: { id: string; user: User }) {
  const [state] = useLoad(() => api.post(id), [id]);
  if (state.status === "loading") return <p className="muted empty">Loading…</p>;
  if (state.status === "error") return <p className="error empty">{state.message === "not found" ? "This post doesn't exist." : state.message}</p>;
  if (!state.data.post.can_edit) return <p className="error empty">Only the author can edit this post.</p>;
  return <PostEditor key={id} initial={state.data.post} user={user} />;
}

function PostEditor({ initial }: { initial: Post; user: User }) {
  const [title, setTitle] = useState(initial.title);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [words, setWords] = useState(() => wordCount(initial.body_text));
  const [post, setPost] = useState(initial);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);

  const s = useRef({ rev: initial.rev, dirty: false, saving: false, retries: 0, timer: 0 as unknown as ReturnType<typeof setTimeout>, firstDirtyAt: 0, title: initial.title });

  const editor = useEditor({
    extensions: extensions(),
    content: initial.body_json,
    editorProps: {
      attributes: { class: "prose editor-surface", spellcheck: "true" },
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])].filter(isImageFile);
        if (!files.length) return false;
        startUploads(files, view.state.selection.to);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = [...(event.dataTransfer?.files ?? [])].filter(isImageFile);
        if (!files.length) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        startUploads(files, pos);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      setWords(wordCount(e.getText()));
      markDirty();
    },
  });
  const editorRef = useRef(editor);
  editorRef.current = editor;

  // --- autosave -------------------------------------------------------------

  const save = useCallback(async () => {
    const st = s.current;
    const ed = editorRef.current;
    if (!ed || st.saving || !st.dirty) return;
    clearTimeout(st.timer);
    st.saving = true;
    st.dirty = false;
    st.firstDirtyAt = 0;
    setStatus("saving");
    try {
      const res = await api.savePost(initial.id, { title: st.title, body_json: ed.getJSON() as DocNode, rev: st.rev });
      st.rev = res.rev;
      st.retries = 0;
      setPost((p) => ({ ...p, rev: res.rev, updated_at: res.updated_at, slug: res.slug, title: st.title }));
      setStatus(st.dirty ? "unsaved" : "saved");
    } catch (err) {
      st.dirty = true;
      if (err instanceof ApiError && err.status === 409 && err.data.current) {
        setConflict(err.data.current as Conflict);
        setStatus("conflict");
      } else {
        // Keep the text, show "Not saved", and retry with backoff until it works.
        setStatus("offline");
        st.retries++;
        st.timer = setTimeout(() => void save(), Math.min(30_000, 1000 * 2 ** st.retries));
      }
    } finally {
      st.saving = false;
      if (st.dirty && st.retries === 0 && !conflictRef.current) st.timer = setTimeout(() => void save(), 400);
    }
  }, [initial.id]);

  const conflictRef = useRef(conflict);
  conflictRef.current = conflict;

  const markDirty = useCallback(() => {
    const st = s.current;
    st.dirty = true;
    if (!st.firstDirtyAt) st.firstDirtyAt = Date.now();
    if (conflictRef.current) return;
    setStatus((cur) => (cur === "offline" ? cur : "unsaved"));
    clearTimeout(st.timer);
    // Save 1.2s after typing pauses, or at least every 5s while typing continuously.
    const waited = Date.now() - st.firstDirtyAt;
    st.timer = setTimeout(() => void save(), waited > 5000 ? 0 : 1200);
  }, [save]);

  useEffect(() => {
    const onOnline = () => {
      s.current.retries = 0;
      void save();
    };
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (s.current.dirty || s.current.saving || pendingUploads() > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("beforeunload", beforeUnload);
      clearTimeout(s.current.timer);
      // Flush on leaving the page within the app.
      if (s.current.dirty && !conflictRef.current) void save();
    };
  }, [save]);

  function resolveConflict(keep: "mine" | "theirs") {
    if (!conflict || !editor) return;
    s.current.rev = conflict.rev;
    if (keep === "theirs") {
      s.current.title = conflict.title;
      setTitle(conflict.title);
      editor.commands.setContent(conflict.body_json, { emitUpdate: false });
      setWords(wordCount(editor.getText()));
      s.current.dirty = false;
      setStatus("saved");
    }
    setConflict(null);
    conflictRef.current = null;
    if (keep === "mine") {
      s.current.dirty = true;
      void save();
    }
  }

  // --- images ---------------------------------------------------------------

  function replaceImageAttrs(key: string, attrs: Record<string, unknown>) {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) return;
    const { state, view } = ed;
    state.doc.descendants((node, pos) => {
      if (node.type.name === "image" && node.attrs.uploadKey === key) {
        view.dispatch(state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
        return false;
      }
      return true;
    });
  }

  function startUploads(files: File[], pos?: number) {
    const ed = editorRef.current;
    if (!ed || !files.length) return;
    const keys = files.map(() => crypto.randomUUID());
    files.forEach((file, i) => {
      const canPreview = /image\/(jpeg|png|webp|gif)/.test(file.type);
      setUpload(keys[i], { progress: 0, preview: canPreview ? URL.createObjectURL(file) : undefined });
    });
    const nodes = keys.map((uploadKey) => ({ type: "image", attrs: { uploadKey } }));
    const at = pos ?? ed.state.selection.to;
    ed.chain().focus().insertContentAt(at, nodes).run();

    files.forEach((file, i) => {
      const key = keys[i];
      let prepared: Prepared | null = null;
      const run = async () => {
        setUpload(key, { error: undefined, retry: undefined, progress: 0 });
        try {
          prepared ??= await prepareImage(file);
          setUpload(key, { preview: URL.createObjectURL(prepared.blob) });
          const res = await uploadImage(prepared, initial.id, (f) => setUpload(key, { progress: f }));
          replaceImageAttrs(key, { id: res.id, width: res.width, height: res.height, uploadKey: null });
          setUpload(key, null);
        } catch (err) {
          setUpload(key, { error: err instanceof Error ? err.message : "Upload failed", retry: () => void run() });
        }
      };
      void run();
    });
  }

  function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])].filter(isImageFile);
    e.target.value = "";
    startUploads(files);
  }

  // --- title ----------------------------------------------------------------

  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  useEffect(() => {
    // New, empty posts start in the title.
    if (!initial.title && titleRef.current) titleRef.current.focus();
  }, [initial.title]);

  const statusLabel: Record<SaveStatus, string> = {
    saved: "Saved",
    saving: "Saving…",
    unsaved: "Saving…",
    offline: "Not saved",
    conflict: "Not saved",
  };

  if (!editor) return null;

  return (
    <div className="editor-page">
      <div className="editor-bar">
        <a className="icon-btn" {...linkTo(post.state === "draft" ? "/app/drafts" : `/app/posts/${post.id}`)} aria-label="Done">
          <Icon name="back" />
        </a>
        <span className={`save-status ${status}`} role="status" aria-live="polite">
          {status === "saved" && <Icon name="check" size={14} />}
          {statusLabel[status]}
        </span>
        <span className="muted words">{words.toLocaleString()} words</span>
        <span className="spacer" />
        <VisibilityControl
          post={post}
          onChange={(next) => setPost((p) => ({ ...p, ...next }))}
          beforeChange={save}
        />
        <a className="button secondary small" {...linkTo(`/app/posts/${post.id}`)}>
          Done
        </a>
      </div>

      {status === "offline" && <div className="banner warn">Not saved: you seem to be offline. Your text is safe here, and it'll save as soon as the connection is back.</div>}
      {conflict && (
        <div className="banner conflict">
          <p>
            <strong>This post was changed on another device</strong> ({new Date(conflict.updated_at).toLocaleTimeString()}). Which version do you want to keep?
          </p>
          <div className="row">
            <button onClick={() => resolveConflict("mine")}>Keep this version</button>
            <button className="secondary" onClick={() => resolveConflict("theirs")}>
              Use the other version
            </button>
          </div>
        </div>
      )}

      <div className="editor-doc">
        <textarea
          ref={titleRef}
          className="title-input"
          placeholder="Title"
          rows={1}
          value={title}
          onChange={(e) => {
            const t = e.target.value.replace(/\n/g, " ");
            setTitle(t);
            s.current.title = t;
            markDirty();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || (e.key === "ArrowDown" && e.currentTarget.selectionStart === title.length)) {
              e.preventDefault();
              editor.commands.focus("start");
            }
          }}
        />
        <EditorContent editor={editor} />
      </div>

      <input ref={fileInput} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={onFiles} />
      <Toolbar editor={editor} onPickImages={() => fileInput.current?.click()} />
    </div>
  );
}

/** Creates a draft and opens it in the editor. */
export function NewPost() {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api.createPost().then(
      ({ id }) => navigate(`/app/posts/${id}/edit`, { replace: true }),
      (err: Error) => setError(err.message),
    );
  }, []);
  return error ? <p className="error empty">{error}</p> : <p className="muted empty">Starting a new post…</p>;
}
