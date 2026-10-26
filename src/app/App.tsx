import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, type User } from "./api";
import { EditorPage, NewPost } from "./Editor";
import { Drafts, Feed, NotFound, Outbox, Search, Settings } from "./pages";
import { PostView } from "./PostView";
import { linkTo, navigate, usePath } from "./router";
import { Avatar, Icon } from "./ui";

type Session = { status: "loading" } | { status: "signed-out" } | { status: "signed-in"; user: User };
type DevInfo = { enabled: boolean; users?: { email: string; display_name: string }[] };

export function App() {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const [dev, setDev] = useState<DevInfo>({ enabled: false });
  const path = usePath();
  const isVerify = path === "/app/auth/verify";

  useEffect(() => {
    api.devInfo().then(setDev, () => {});
    if (isVerify) return;
    api
      .me()
      .then(({ user }) => setSession({ status: "signed-in", user }))
      .catch(() => setSession({ status: "signed-out" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signedIn = (user: User) => {
    setSession({ status: "signed-in", user });
    if (isVerify || path === "/app/signin") navigate("/app", { replace: true });
  };

  if (isVerify) return <Verify onSignedIn={signedIn} />;
  if (session.status === "loading") return <main className="center" aria-busy="true" />;
  if (session.status === "signed-out") return <SignIn dev={dev} onSignedIn={signedIn} />;
  return (
    <Shell
      path={path}
      user={session.user}
      dev={dev}
      onUser={(user) => setSession({ status: "signed-in", user })}
      onSignedOut={() => setSession({ status: "signed-out" })}
    />
  );
}

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

function SignIn({ dev, onSignedIn }: { dev: DevInfo; onSignedIn: (u: User) => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function requestLink(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.requestLink(email);
      setStep("code");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn((await api.verifyCode(email, code)).user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <div className="card">
        <h1 className="wordmark">emlog</h1>
        {step === "code" ? (
          <form onSubmit={verifyCode}>
            <p>
              If <strong>{email}</strong> can sign in, an email is on its way. Tap the link in it, or type the 6-digit code here:
            </p>
            <input
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              placeholder="123456"
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-label="Sign-in code"
            />
            {error && <p className="error">{error}</p>}
            <button type="submit" disabled={busy || code.replace(/\D/g, "").length !== 6}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <button type="button" className="link" onClick={() => { setStep("email"); setCode(""); setError(null); }}>
              Use a different email
            </button>
          </form>
        ) : (
          <form onSubmit={requestLink}>
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" inputMode="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
            {error && <p className="error">{error}</p>}
            <button type="submit" disabled={busy}>
              {busy ? "Sending…" : "Email me a sign-in link"}
            </button>
          </form>
        )}
        {dev.enabled && dev.users && (
          <div className="dev-box">
            <p className="muted small">Local dev: sign in instantly as</p>
            {dev.users.map((u) => (
              <button key={u.email} className="secondary" onClick={async () => onSignedIn((await api.devLogin(u.email)).user)}>
                {u.display_name} <span className="muted small">({u.email})</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

function Verify({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const token = new URLSearchParams(location.search).get("token");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : "This sign-in link is missing its token.");

  async function signIn() {
    if (!token) return;
    setBusy(true);
    try {
      onSignedIn((await api.verify(token)).user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <div className="card">
        <h1 className="wordmark">emlog</h1>
        {error ? (
          <>
            <p className="error">{error}</p>
            <a href="/app">Back to sign in</a>
          </>
        ) : (
          // A button rather than an automatic sign-in, so email link scanners can't use up the link.
          <button onClick={signIn} disabled={busy} autoFocus>
            {busy ? "Signing in…" : "Continue to emlog"}
          </button>
        )}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Signed-in shell
// ---------------------------------------------------------------------------

function UserMenu({ user, dev, onSignedOut, onUser }: { user: User; dev: DevInfo; onSignedOut: () => void; onUser: (u: User) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function signOut() {
    await api.logout().catch(() => {});
    navigate("/app", { replace: true });
    onSignedOut();
  }

  const other = dev.users?.find((u) => u.email !== user.email);
  return (
    <div className="user-menu" ref={ref}>
      <button className="avatar-btn" onClick={() => setOpen((o) => !o)} aria-label="Account" aria-expanded={open}>
        <Avatar author={user} size={30} />
      </button>
      {open && (
        <div className="menu right" role="menu">
          <div className="menu-head">
            <strong>{user.display_name}</strong>
            <span className="muted small">{user.email}</span>
          </div>
          <a role="menuitem" {...linkTo("/app/settings")} onClick={(e) => { setOpen(false); linkTo("/app/settings").onClick(e); }}>
            Settings
          </a>
          {dev.enabled && (
            <>
              <a role="menuitem" {...linkTo("/app/dev/outbox")} onClick={(e) => { setOpen(false); linkTo("/app/dev/outbox").onClick(e); }}>
                <Icon name="mail" size={16} /> Dev outbox
              </a>
              {other && (
                <button
                  role="menuitem"
                  onClick={async () => {
                    setOpen(false);
                    onUser((await api.devLogin(other.email)).user);
                    navigate(location.pathname + location.search, { replace: true });
                  }}
                >
                  Switch to {other.display_name}
                </button>
              )}
            </>
          )}
          <a role="menuitem" href="/" target="_blank" rel="noreferrer">
            Public site
          </a>
          <button role="menuitem" onClick={signOut}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Shell({
  path,
  user,
  dev,
  onUser,
  onSignedOut,
}: {
  path: string;
  user: User;
  dev: DevInfo;
  onUser: (u: User) => void;
  onSignedOut: () => void;
}) {
  const edit = path.match(/^\/app\/posts\/([^/]+)\/edit$/)?.[1];
  const view = path.match(/^\/app\/posts\/([^/]+)$/)?.[1];

  let page: React.ReactNode;
  if (edit) page = <EditorPage key={`e-${edit}`} id={decodeURIComponent(edit)} user={user} />;
  else if (view) page = <PostView key={`v-${view}-${user.id}`} id={decodeURIComponent(view)} user={user} />;
  else if (path === "/app" || path === "/app/") page = <Feed key={user.id} user={user} />;
  else if (path === "/app/drafts") page = <Drafts key={user.id} user={user} />;
  else if (path === "/app/new") page = <NewPost />;
  else if (path === "/app/search") page = <Search />;
  else if (path === "/app/settings") page = <Settings user={user} onUser={onUser} />;
  else if (path === "/app/dev/outbox") page = <Outbox />;
  else page = <NotFound />;

  const isFeed = path === "/app" || path === "/app/";
  return (
    <div className={`shell${edit ? " editing" : ""}${view ? " reading" : ""}`}>
      {dev.enabled && <div className="dev-ribbon">Dev · signed in as {user.display_name}</div>}
      {!edit && (
        <header className="topbar">
          <a className="wordmark small" {...linkTo("/app")}>
            emlog
          </a>
          <nav>
            <a {...linkTo("/app")} aria-current={isFeed ? "page" : undefined}>
              Feed
            </a>
            <a {...linkTo("/app/drafts")} aria-current={path === "/app/drafts" ? "page" : undefined}>
              Drafts
            </a>
          </nav>
          <span className="spacer" />
          <a className="icon-btn" {...linkTo("/app/search")} aria-label="Search" aria-current={path === "/app/search" ? "page" : undefined}>
            <Icon name="search" />
          </a>
          <a className="button small new-post" {...linkTo("/app/new")}>
            <Icon name="plus" size={16} />
            <span>New post</span>
          </a>
          <UserMenu user={user} dev={dev} onSignedOut={onSignedOut} onUser={onUser} />
        </header>
      )}
      <main>{page}</main>
    </div>
  );
}
