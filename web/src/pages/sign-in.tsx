import { CircleAlert, Mail, MailCheck } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, api } from "@/lib/api";

/** Query parameters that mean a sign-in link came back without a session. */
const LINK_FAILED_PARAMS = ["error", "link", "neon_auth_session_verifier"];

/** How long a link works; the Neon Auth branch is set to the same (docs/PREREQUISITES.md). */
const LINK_MINUTES = 15;

/**
 * A pending MCP connection (AID-005): the authorization page sends people here with `next` (the
 * page to come back to, only ever /authorize) and `client` (the name the app registered, shown as
 * unverified, as on that page). The server checks `next` again before it goes into the link.
 */
interface PendingConnection {
  next: string;
  client: string;
}

function pendingConnection(): PendingConnection | null {
  const params = new URLSearchParams(window.location.search);
  const next = params.get("next");
  if (next === null || !next.startsWith("/authorize?")) {
    return null;
  }
  const client = (params.get("client") ?? "").trim().slice(0, 200);
  return { next, client: client === "" ? "An app" : client };
}

/** The first letter or digit of a name, for a neutral monogram that resembles no brand. */
function monogram(name: string): string {
  return (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?").toUpperCase();
}

function linkFailed(): boolean {
  const params = new URLSearchParams(window.location.search);
  return LINK_FAILED_PARAMS.some((name) => params.has(name));
}

function sendError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      const minutes = Math.max(1, Math.ceil((error.retryAfterSeconds ?? 600) / 60));
      return `Too many sign-in links were asked for. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
    }
    if (error.code === "invalid_field") {
      return error.message;
    }
  }
  return "Couldn't send the sign-in link. Check your connection and try again.";
}

/**
 * Person sign-in (branded-sign-in): the AIdeas text lockup, one method (a link by email, with a
 * mail icon beside its label) and its sent, failed and expired-link states.
 */
export function SignInPage() {
  const navigate = useNavigate();
  const emailId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedLink] = useState(linkFailed);
  const [pending] = useState(pendingConnection);

  useEffect(() => {
    document.title = "Sign in - AIdeas";
    // A failed link leaves its parameters in the URL; drop them so a reload starts clean.
    if (failedLink && pending === null) {
      window.history.replaceState(null, "", "/sign-in");
    }
    let active = true;
    // Neon Auth answers null (not 401) without a session, so a signed-out visit logs no error.
    api<{ user?: { email?: string } } | null>("GET", "/api/auth/get-session")
      .then((session) => {
        if (active && session?.user?.email !== undefined) {
          if (pending !== null) {
            // Already signed in: go straight back to the authorization page.
            window.location.assign(pending.next);
          } else {
            navigate("/ideas", { replace: true });
          }
        }
      })
      .catch(() => {
        // Neon Auth unreachable: the form still works, so stay on this page.
      });
    return () => {
      active = false;
    };
  }, [failedLink, navigate, pending]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = email.trim();
    if (address === "") {
      setError("Email is required.");
      inputRef.current?.focus();
      return;
    }
    setSending(true);
    setError(null);
    try {
      await api<unknown>(
        "POST",
        "/api/auth/sign-in/magic-link",
        pending === null ? { email: address } : { email: address, next: pending.next },
      );
      setSentTo(address);
    } catch (failure) {
      setError(sendError(failure));
      inputRef.current?.focus();
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-start justify-center px-4 py-10 sm:place-items-center">
      <div className="w-full max-w-sm">
        <a
          href="/"
          className="mb-6 inline-block rounded-md font-serif text-2xl font-bold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          AIdeas
        </a>
        <div className="rounded-xl border bg-card p-6 shadow-sm sm:p-7">
          {sentTo === null ? (
            <>
              {pending !== null && (
                <div className="mb-5 flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted font-semibold text-muted-foreground"
                  >
                    {monogram(pending.client)}
                  </span>
                  <div className="min-w-0 text-sm">
                    <p className="font-medium break-words" translate="no">
                      {pending.client}
                    </p>
                    <p className="text-muted-foreground">
                      Asking to use AIdeas. Its name isn&rsquo;t verified.
                    </p>
                  </div>
                </div>
              )}
              <h1 className="text-2xl font-semibold tracking-tight">
                {pending === null ? "Sign in to AIdeas" : `Sign in to connect ${pending.client}`}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {pending === null ? (
                  <>
                    AIdeas emails you a link that signs you in. Use the email your agents&rsquo;
                    AgentMail account belongs to, and you&rsquo;ll see the ideas they keep.
                  </>
                ) : (
                  <>
                    AIdeas emails you a link that signs you in and brings you back to allow or deny
                    the connection. Use the email your agents&rsquo; AgentMail account belongs to.
                  </>
                )}
              </p>
              {failedLink && (
                <Alert className="mt-5">
                  <CircleAlert aria-hidden="true" />
                  <AlertTitle>That sign-in link didn&rsquo;t work</AlertTitle>
                  <AlertDescription>
                    It may have expired or been used already. Send a new link.
                  </AlertDescription>
                </Alert>
              )}
              <form className="mt-6 space-y-4" onSubmit={send} noValidate>
                <div className="space-y-2">
                  <Label htmlFor={emailId}>Email</Label>
                  <Input
                    ref={inputRef}
                    id={emailId}
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="off"
                    spellCheck={false}
                    autoFocus={window.matchMedia("(pointer: fine)").matches}
                    placeholder="you@example.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    aria-invalid={error !== null}
                    aria-describedby={error !== null ? errorId : undefined}
                  />
                  {error !== null && (
                    <p id={errorId} className="text-sm text-destructive">
                      {error}
                    </p>
                  )}
                </div>
                <Button
                  type="submit"
                  size="lg"
                  className="w-full"
                  disabled={sending}
                  aria-busy={sending}
                >
                  <Mail aria-hidden="true" />
                  {sending ? "Sending the link…" : "Email me a sign-in link"}
                </Button>
              </form>
            </>
          ) : (
            <div aria-live="polite">
              <MailCheck aria-hidden="true" className="mb-4 size-8 text-muted-foreground" />
              <h1 className="text-2xl font-semibold tracking-tight">Check your email</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                AIdeas sent a sign-in link to{" "}
                <strong className="font-medium text-foreground" translate="no">
                  {sentTo}
                </strong>
                . Open it within {LINK_MINUTES} minutes.
              </p>
              <Button
                variant="outline"
                size="lg"
                className="mt-6 w-full"
                onClick={() => {
                  setSentTo(null);
                  setError(null);
                }}
              >
                Use a different email
              </Button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
