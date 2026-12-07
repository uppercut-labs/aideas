import { ArrowLeft, CircleAlert, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { type LinkRow, LinksEditor, newLinkRow } from "@/components/links-editor";
import { useSessionEmail } from "@/components/session";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  actorLabel,
  api,
  type Change,
  type Idea,
  type IdeaFields,
  LIMITS,
  STATUS_LABELS,
  STATUSES,
  type Status,
} from "@/lib/api";
import { curlyQuotes, date, exact, when } from "@/lib/format";

interface Draft {
  title: string;
  pitch: string;
  status: Status;
  tags: string;
  next_step: string;
  notes: string;
  links: LinkRow[];
}

function draftOf(idea: Idea): Draft {
  return {
    title: idea.title,
    pitch: idea.pitch,
    status: idea.status,
    tags: idea.tags.join(", "),
    next_step: idea.next_step,
    notes: idea.notes,
    links: idea.links.map((link) => newLinkRow(link)),
  };
}

function parseTags(text: string): string[] {
  return text
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag !== "");
}

/** What the draft would save: the same normalisation the API applies (src/ideas.ts). */
function fieldsOf(draft: Draft): IdeaFields {
  return {
    title: draft.title.trim(),
    pitch: draft.pitch.trim(),
    status: draft.status,
    tags: [...new Set(parseTags(draft.tags))],
    next_step: draft.next_step.trim(),
    notes: draft.notes,
    links: draft.links
      .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
      .filter((link) => link.label !== "" || link.url !== ""),
  };
}

function sameFields(a: IdeaFields, b: IdeaFields): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const FIELD_NAMES: Record<string, string> = {
  title: "Title",
  pitch: "Pitch",
  status: "Status",
  tags: "Tags",
  next_step: "Next step",
  notes: "Notes",
  links: "Links",
};

function showValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") {
    return (STATUSES as readonly string[]).includes(value)
      ? STATUS_LABELS[value as Status]
      : value.length > 160
        ? `${value.slice(0, 160)}…`
        : value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    return value
      .map((item) =>
        typeof item === "object" && item !== null && "label" in item && "url" in item
          ? `${String(item.label)} (${String(item.url)})`
          : String(item),
      )
      .join(", ");
  }
  return JSON.stringify(value);
}

function History({ changes }: { changes: Change[] | null }) {
  const me = useSessionEmail();
  if (changes === null) {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading the history…</span>
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  if (changes.length === 0) {
    return <p className="text-sm text-muted-foreground">No changes recorded.</p>;
  }
  return (
    <ol className="space-y-4">
      {changes.map((change) => {
        const fields = Object.entries(change.diff);
        return (
          <li key={change.id} className="border-l pl-4">
            <p className="text-sm">
              <span className="font-medium">{actorLabel(change.actor, me)}</span>{" "}
              <span className="text-muted-foreground">
                <time dateTime={change.at} title={exact(change.at)}>
                  {when(change.at)}
                </time>
              </span>
            </p>
            <p className="mt-1 text-sm text-muted-foreground">{curlyQuotes(change.summary)}</p>
            {fields.length > 0 && (
              <details className="mt-1 text-sm">
                <summary className="w-fit cursor-pointer rounded-sm py-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                  Details
                </summary>
                <dl className="mt-2 space-y-2">
                  {fields.map(([field, { from, to }]) => (
                    <div key={field}>
                      <dt className="font-medium">{FIELD_NAMES[field] ?? field}</dt>
                      <dd className="break-words text-muted-foreground">
                        {showValue(from)} → {showValue(to)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint !== undefined && error === undefined && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

type Load =
  | { state: "loading" }
  | { state: "missing" }
  | { state: "error"; message: string }
  | { state: "ready"; idea: Idea };

export function IdeaPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const ids = {
    title: useId(),
    pitch: useId(),
    status: useId(),
    tags: useId(),
    next: useId(),
    notes: useId(),
  };
  const formRef = useRef<HTMLFormElement>(null);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [leaving, setLeaving] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs the load when the person presses Try again.
  useEffect(() => {
    let active = true;
    setLoad({ state: "loading" });
    setChanges(null);
    Promise.all([
      api<Idea>("GET", `/api/ideas/${encodeURIComponent(id)}`),
      api<{ changes: Change[] }>("GET", `/api/ideas/${encodeURIComponent(id)}/changes`),
    ])
      .then(([idea, history]) => {
        if (!active) return;
        setLoad({ state: "ready", idea });
        setDraft(draftOf(idea));
        setChanges(history.changes);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ApiError && error.status === 404) setLoad({ state: "missing" });
        else
          setLoad({
            state: "error",
            message: error instanceof Error ? error.message : String(error),
          });
      });
    return () => {
      active = false;
    };
  }, [id, attempt]);

  const idea = load.state === "ready" ? load.idea : null;
  useEffect(() => {
    document.title = idea !== null ? `${idea.title} - AIdeas` : "Idea - AIdeas";
  }, [idea]);

  const dirty = useMemo(
    () => idea !== null && draft !== null && !sameFields(fieldsOf(draft), fieldsOf(draftOf(idea))),
    [idea, draft],
  );

  // Unsaved changes: ask before leaving inside the app, and let the browser warn on reload.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    return dirty && !leaving && currentLocation.pathname !== nextLocation.pathname;
  });
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function edit(change: Partial<Draft>) {
    setDraft((current) => (current === null ? current : { ...current, ...change }));
    setSaved(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (idea === null || draft === null) return;
    const fields = fieldsOf(draft);
    if (fields.title === "") {
      setErrors({ title: "Title is required." });
      document.getElementById(ids.title)?.focus();
      return;
    }
    setSaving(true);
    setErrors({});
    setFormError(null);
    try {
      const updated = await api<Idea>("PATCH", `/api/ideas/${idea.id}`, fields);
      setLoad({ state: "ready", idea: updated });
      setDraft(draftOf(updated));
      setSaved(
        sameFields(fieldsOf(draftOf(idea)), fields) ? "No changes to save" : "Changes saved",
      );
      const history = await api<{ changes: Change[] }>("GET", `/api/ideas/${idea.id}/changes`);
      setChanges(history.changes);
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        failure.code === "invalid_field" &&
        failure.field !== undefined
      ) {
        const field = failure.field.startsWith("tags") ? "tags" : failure.field;
        setErrors({ [field]: failure.message });
        const target: Record<string, string> = {
          title: ids.title,
          pitch: ids.pitch,
          status: ids.status,
          tags: ids.tags,
          next_step: ids.next,
          notes: ids.notes,
        };
        const element = target[field];
        if (element !== undefined) document.getElementById(element)?.focus();
        else formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
      } else {
        setFormError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (idea === null) return;
    await api<unknown>("DELETE", `/api/ideas/${idea.id}`);
    setLeaving(true);
    setConfirmDelete(false);
    navigate("/ideas", { replace: true, state: { deleted: idea.title } });
  }

  const describedBy = (name: string, id: string, hint: boolean) =>
    errors[name] !== undefined ? `${id}-error` : hint ? `${id}-hint` : undefined;

  if (load.state === "loading" || (load.state === "ready" && draft === null)) {
    return (
      <div aria-busy="true" className="space-y-4">
        <span className="sr-only">Loading the idea…</span>
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (load.state === "missing") {
    return (
      <div className="rounded-xl border border-dashed px-6 py-10 text-center">
        <h1 className="text-xl font-semibold">Idea not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          It was deleted, or it belongs to someone else.
        </p>
        <Button asChild variant="outline" className="mt-4">
          <Link to="/ideas">Back to ideas</Link>
        </Button>
      </div>
    );
  }

  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>Couldn&rsquo;t load this idea</AlertTitle>
        <AlertDescription>
          <p>{load.message}</p>
          <Button variant="outline" className="mt-3" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (idea === null || draft === null) return null;
  const pitchLength = [...draft.pitch].length;

  return (
    <>
      <Link
        to="/ideas"
        className="inline-flex h-9 items-center gap-2 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Ideas
      </Link>

      <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words">{idea.title}</h1>
        <StatusBadge status={idea.status} className="mt-1" />
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Added {date(idea.created_at)}. Updated{" "}
        <time dateTime={idea.updated_at} title={exact(idea.updated_at)}>
          {when(idea.updated_at)}
        </time>
        .
      </p>

      <form
        ref={formRef}
        className="mt-8 space-y-6"
        onSubmit={save}
        noValidate
        aria-label="Edit idea"
      >
        <Field id={ids.title} label="Title" error={errors["title"]}>
          <Input
            id={ids.title}
            name="title"
            required
            maxLength={LIMITS.title}
            value={draft.title}
            onChange={(event) => edit({ title: event.target.value })}
            aria-invalid={errors["title"] !== undefined}
            aria-describedby={describedBy("title", ids.title, false)}
          />
        </Field>

        <Field
          id={ids.pitch}
          label="Pitch"
          hint={`One or two sentences. ${pitchLength} of ${LIMITS.pitch} characters.`}
          error={errors["pitch"]}
        >
          <Textarea
            id={ids.pitch}
            name="pitch"
            rows={2}
            maxLength={LIMITS.pitch}
            value={draft.pitch}
            onChange={(event) => edit({ pitch: event.target.value })}
            aria-invalid={errors["pitch"] !== undefined}
            aria-describedby={describedBy("pitch", ids.pitch, true)}
          />
        </Field>

        <div className="grid gap-6 sm:grid-cols-2">
          <Field id={ids.status} label="Status" error={errors["status"]}>
            <NativeSelect
              id={ids.status}
              name="status"
              className="w-full"
              value={draft.status}
              onChange={(event) => edit({ status: event.target.value as Status })}
            >
              {STATUSES.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {STATUS_LABELS[status]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field
            id={ids.tags}
            label="Tags"
            hint={`Separate tags with commas. Up to ${LIMITS.tags}.`}
            error={errors["tags"]}
          >
            <Input
              id={ids.tags}
              name="tags"
              autoComplete="off"
              autoCapitalize="off"
              placeholder="game, weekend"
              value={draft.tags}
              onChange={(event) => edit({ tags: event.target.value })}
              aria-invalid={errors["tags"] !== undefined}
              aria-describedby={describedBy("tags", ids.tags, true)}
            />
          </Field>
        </div>

        <LinksEditor rows={draft.links} onChange={(links) => edit({ links })} errors={errors} />

        <Field id={ids.next} label="Next step" error={errors["next_step"]}>
          <Textarea
            id={ids.next}
            name="next_step"
            rows={2}
            value={draft.next_step}
            onChange={(event) => edit({ next_step: event.target.value })}
            aria-invalid={errors["next_step"] !== undefined}
            aria-describedby={describedBy("next_step", ids.next, false)}
          />
        </Field>

        <Field id={ids.notes} label="Notes" error={errors["notes"]}>
          <Textarea
            id={ids.notes}
            name="notes"
            rows={6}
            className="min-h-32"
            value={draft.notes}
            onChange={(event) => edit({ notes: event.target.value })}
            aria-invalid={errors["notes"] !== undefined}
            aria-describedby={describedBy("notes", ids.notes, false)}
          />
        </Field>

        {formError !== null && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>Couldn&rsquo;t save the changes</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}

        <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80">
          <Button type="submit" disabled={saving} aria-busy={saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
          <p className="text-sm text-muted-foreground" role="status">
            {saving ? "" : dirty ? "Unsaved changes" : (saved ?? "")}
          </p>
        </div>
      </form>

      <section aria-labelledby="history-heading" className="mt-12">
        <h2 id="history-heading" className="text-lg font-semibold tracking-tight">
          History
        </h2>
        <p className="mt-1 mb-4 text-sm text-muted-foreground">
          Every change, newest first, with the agent or person who made it.
        </p>
        <History changes={changes} />
      </section>

      <section aria-labelledby="delete-heading" className="mt-12 rounded-xl border p-5">
        <h2 id="delete-heading" className="text-lg font-semibold tracking-tight">
          Delete idea
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The idea leaves your list and your agents&rsquo; lists at once. AIdeas removes it and its
          history for good after 30 days. Agents can&rsquo;t delete ideas; they mark them Dropped.
        </p>
        <Button variant="destructive" className="mt-4" onClick={() => setConfirmDelete(true)}>
          <Trash2 aria-hidden="true" />
          Delete idea…
        </Button>
      </section>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete idea"
        confirmLabel="Delete idea"
        busyLabel="Deleting…"
        onConfirm={remove}
        onClose={() => setConfirmDelete(false)}
      >
        <p>
          “<span className="font-medium text-foreground">{idea.title}</span>” leaves your list and
          your agents&rsquo; lists. After 30 days AIdeas removes it for good, and it can&rsquo;t be
          brought back.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="Discard changes"
        confirmLabel="Discard changes"
        busyLabel="Leaving…"
        onConfirm={async () => {
          if (blocker.state === "blocked") blocker.proceed();
        }}
        onClose={() => {
          if (blocker.state === "blocked") blocker.reset();
        }}
      >
        <p>This idea has changes you haven&rsquo;t saved. Leave the page and lose them?</p>
      </ConfirmDialog>
    </>
  );
}
