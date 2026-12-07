import { CircleAlert, Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useSessionEmail } from "@/components/session";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { actorLabel, api, type Idea, ideasQuery, STATUS_LABELS, STATUSES } from "@/lib/api";
import { curlyQuotes, exact, plural, when } from "@/lib/format";

/** The status filter's value: a status, "not_built" (idea, planned or in progress), or all. */
function filterValue(params: URLSearchParams): string {
  if (params.get("not_built") === "true") {
    return "not_built";
  }
  return params.get("status") ?? "";
}

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; ideas: Idea[] };

function IdeaRow({ idea, onTag }: { idea: Idea; onTag: (tag: string) => void }) {
  const me = useSessionEmail();
  const change = idea.last_change;
  return (
    <li className="group relative rounded-xl border bg-card p-4 transition-colors hover:border-input sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <h2 className="min-w-0 text-base font-semibold break-words">
          <Link
            to={`/ideas/${idea.id}`}
            className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
          >
            {idea.title}
          </Link>
        </h2>
        <StatusBadge status={idea.status} />
      </div>
      {idea.pitch !== "" && (
        <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{idea.pitch}</p>
      )}
      {idea.next_step !== "" && (
        <p className="mt-2 line-clamp-2 text-sm">
          <span className="font-medium">Next step:</span> {idea.next_step}
        </p>
      )}
      {idea.tags.length > 0 && (
        <ul className="relative z-10 mt-3 flex flex-wrap gap-2" aria-label="Tags">
          {idea.tags.map((tag) => (
            <li key={tag}>
              <button
                type="button"
                onClick={() => onTag(tag)}
                className="inline-flex h-7 items-center rounded-md bg-secondary px-2 text-xs text-secondary-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-9"
                aria-label={`Show ideas tagged ${tag}`}
              >
                {tag}
              </button>
            </li>
          ))}
        </ul>
      )}
      {change !== null && (
        <p className="mt-3 text-xs text-muted-foreground">
          {actorLabel(change.actor, me)},{" "}
          <time dateTime={change.at} title={exact(change.at)}>
            {when(change.at)}
          </time>
          : {curlyQuotes(change.summary)}
        </p>
      )}
    </li>
  );
}

function LoadingList() {
  return (
    <ul aria-busy="true" aria-label="Loading ideas" className="space-y-3">
      {[0, 1, 2].map((row) => (
        <li key={row} className="rounded-xl border bg-card p-5">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="mt-3 h-4 w-full" />
          <Skeleton className="mt-2 h-4 w-1/2" />
        </li>
      ))}
    </ul>
  );
}

export function IdeasPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const searchId = useId();
  const statusId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const deleted = (location.state as { deleted?: string } | null)?.deleted;

  const query = ideasQuery(params);
  const filtered = ["q", "status", "tag", "not_built"].some((name) => params.has(name));

  useEffect(() => {
    document.title = "Ideas - AIdeas";
  }, []);

  useEffect(() => {
    let active = true;
    setLoad((current) =>
      current.state === "ready" && attempt === 0 ? current : { state: "loading" },
    );
    api<{ ideas: Idea[] }>("GET", query)
      .then(({ ideas }) => {
        if (active) setLoad({ state: "ready", ideas });
      })
      .catch((error: unknown) => {
        if (active) {
          setLoad({
            state: "error",
            message: error instanceof Error ? error.message : "The server didn't answer.",
          });
        }
      });
    return () => {
      active = false;
    };
  }, [query, attempt]);

  const update = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      for (const [name, value] of Object.entries(changes)) {
        if (value === null || value === "") next.delete(name);
        else next.set(name, value);
      }
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  // The URL holds the search. Back and Forward put their value in the field; typing pushes the
  // field to the URL a moment after the last key, without a history entry per letter.
  const urlQuery = params.get("q") ?? "";
  const pushed = useRef(urlQuery);
  useEffect(() => {
    if (urlQuery !== pushed.current) {
      pushed.current = urlQuery;
      setSearch(urlQuery);
    }
  }, [urlQuery]);
  useEffect(() => {
    const value = search.trim();
    if (value === pushed.current) return;
    const timer = window.setTimeout(() => {
      pushed.current = value;
      update({ q: value });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, update]);

  function setFilter(value: string) {
    if (value === "not_built") update({ not_built: "true", status: null });
    else update({ status: value, not_built: null });
  }

  function clearFilters() {
    pushed.current = "";
    setSearch("");
    setParams(new URLSearchParams(), { replace: true });
    searchRef.current?.focus();
  }

  const tag = params.get("tag");
  const q = params.get("q");

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Ideas</h1>
        {load.state === "ready" && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {plural(load.ideas.length, "idea", "ideas")}
            {filtered ? " match" : ""}
          </p>
        )}
      </div>

      {deleted !== undefined && (
        <p role="status" className="mt-4 rounded-lg border bg-card px-3 py-2 text-sm">
          Idea deleted: <span className="font-medium">{deleted}</span>
        </p>
      )}

      <search>
        <form
          className="mt-5 grid gap-3 sm:grid-cols-[1fr_12rem]"
          onSubmit={(event) => {
            event.preventDefault();
            pushed.current = search.trim();
            update({ q: search.trim() });
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={searchId}>Search</Label>
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                ref={searchRef}
                id={searchId}
                type="search"
                name="q"
                placeholder="Titles, notes, tags…"
                autoComplete="off"
                className="pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && search !== "") {
                    event.preventDefault();
                    pushed.current = "";
                    setSearch("");
                    update({ q: null });
                  }
                }}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor={statusId}>Status</Label>
            <NativeSelect
              id={statusId}
              className="w-full"
              value={filterValue(params)}
              onChange={(event) => setFilter(event.target.value)}
            >
              <NativeSelectOption value="">All statuses</NativeSelectOption>
              <NativeSelectOption value="not_built">Not built yet</NativeSelectOption>
              {STATUSES.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {STATUS_LABELS[status]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </form>
      </search>

      {tag !== null && (
        <div className="mt-3 flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Tag:</span>
          <Button variant="secondary" size="sm" onClick={() => update({ tag: null })}>
            {tag}
            <X aria-hidden="true" />
            <span className="sr-only">Remove the tag filter</span>
          </Button>
        </div>
      )}

      <section className="mt-6" aria-label="Idea list">
        {load.state === "loading" && <LoadingList />}
        {load.state === "error" && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>Couldn&rsquo;t load your ideas</AlertTitle>
            <AlertDescription>
              <p>{load.message}</p>
              <Button variant="outline" className="mt-3" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {load.state === "ready" && load.ideas.length === 0 && !filtered && (
          <div className="rounded-xl border border-dashed px-6 py-10 text-center">
            <h2 className="text-base font-semibold">No ideas yet</h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
              Ideas show up here when one of your agents adds them. Agents sign in with AgentID, and
              their AgentMail account&rsquo;s owner email has to be the one you signed in with.
            </p>
          </div>
        )}
        {load.state === "ready" && load.ideas.length === 0 && filtered && (
          <div className="rounded-xl border border-dashed px-6 py-10 text-center">
            <h2 className="text-base font-semibold">
              {q !== null && q !== "" ? `No ideas match “${q}”` : "No ideas match these filters"}
            </h2>
            <Button variant="outline" className="mt-4" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        )}
        {load.state === "ready" && load.ideas.length > 0 && (
          <ul className="space-y-3">
            {load.ideas.map((idea) => (
              <IdeaRow key={idea.id} idea={idea} onTag={(value) => update({ tag: value })} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
