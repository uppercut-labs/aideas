import { Ban, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useSessionEmail } from "@/components/session";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { type Agent, type AgentKey, type AgentsPageData, api, type McpGrant } from "@/lib/api";
import { date, exact, when } from "@/lib/format";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready" } & AgentsPageData);

/** A key the person may revoke, with the agent it belongs to. */
interface KeyTarget {
  agent: Agent;
  key: AgentKey;
}

/** An MCP grant the person may revoke: an agent's (with the agent) or their own. */
interface GrantTarget {
  agent: Agent | null;
  grant: McpGrant;
}

function LastUse({ at }: { at: string | null }) {
  return at === null ? (
    <>not used yet</>
  ) : (
    <>
      used{" "}
      <time dateTime={at} title={exact(at)}>
        {when(at)}
      </time>
    </>
  );
}

/** One MCP connection: its client label, the name the app registered, its last use and Revoke. */
function GrantItem({ grant, onRevoke }: { grant: McpGrant; onRevoke: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
      <div className="min-w-0">
        <span className="font-medium break-all" translate="no">
          {grant.client}
        </span>
        <span className="text-muted-foreground">
          {" "}
          MCP connector, registered as <span translate="no">{grant.oauth_client_name}</span>,{" "}
          <LastUse at={grant.last_used_at} />, until {date(grant.expires_at)}
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={onRevoke}
        aria-label={`Revoke the ${grant.client} MCP connection`}
      >
        Revoke…
      </Button>
    </li>
  );
}

/**
 * Each tool signed in for this agent (ADR-015): its agent keys and MCP connections by client
 * label, with their last use and a Revoke button each.
 */
function ToolList({
  agent,
  onRevokeKey,
  onRevokeGrant,
}: {
  agent: Agent;
  onRevokeKey: (target: KeyTarget) => void;
  onRevokeGrant: (target: GrantTarget) => void;
}) {
  if (agent.keys.length === 0 && agent.grants.length === 0) {
    return null;
  }
  return (
    <div className="mt-3">
      <h3 className="text-sm font-medium">Signed-in tools</h3>
      <ul className="mt-2 space-y-2">
        {agent.keys.map((key) => (
          <li
            key={key.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
          >
            <div className="min-w-0">
              <span className="font-medium break-all" translate="no">
                {key.client}
              </span>
              <span className="text-muted-foreground">
                {" "}
                agent key, <LastUse at={key.last_used_at} />, until {date(key.expires_at)}
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onRevokeKey({ agent, key })}
              aria-label={`Revoke the ${key.client} key`}
            >
              Revoke…
            </Button>
          </li>
        ))}
        {agent.grants.map((grant) => (
          <GrantItem
            key={grant.id}
            grant={grant}
            onRevoke={() => onRevokeGrant({ agent, grant })}
          />
        ))}
      </ul>
    </div>
  );
}

function AgentRow({
  agent,
  onCutOff,
  onRevokeKey,
  onRevokeGrant,
}: {
  agent: Agent;
  onCutOff: (agent: Agent) => void;
  onRevokeKey: (target: KeyTarget) => void;
  onRevokeGrant: (target: GrantTarget) => void;
}) {
  const cutOff = agent.cut_off_at !== null;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4 sm:p-5">
      <div className="min-w-0">
        <h2 className="text-base font-semibold break-words">{agent.name ?? agent.email}</h2>
        {agent.name !== null && (
          <p className="text-sm break-all text-muted-foreground" translate="no">
            {agent.email}
          </p>
        )}
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Last used</dt>
          <dd>
            <time dateTime={agent.last_seen_at} title={exact(agent.last_seen_at)}>
              {when(agent.last_seen_at)}
            </time>
          </dd>
          <dt className="text-muted-foreground">First signed in</dt>
          <dd>{date(agent.first_seen_at)}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd>
            {cutOff && agent.cut_off_at !== null ? (
              <span className="inline-flex items-center gap-2 text-destructive">
                <Ban aria-hidden="true" className="size-3.5" />
                Cut off {date(agent.cut_off_at)}
              </span>
            ) : agent.key_expires_at !== null ? (
              <>Active, key until {date(agent.key_expires_at)}</>
            ) : agent.grants.length > 0 ? (
              <>Active through the MCP connector</>
            ) : (
              <>Active, no working key</>
            )}
          </dd>
        </dl>
        {!cutOff && (
          <ToolList agent={agent} onRevokeKey={onRevokeKey} onRevokeGrant={onRevokeGrant} />
        )}
      </div>
      {!cutOff && (
        <Button variant="destructive" onClick={() => onCutOff(agent)}>
          Cut off…
        </Button>
      )}
    </li>
  );
}

export function AgentsPage() {
  const email = useSessionEmail();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState<Agent | null>(null);
  const [keyTarget, setKeyTarget] = useState<KeyTarget | null>(null);
  const [grantTarget, setGrantTarget] = useState<GrantTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Agents - AIdeas";
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs the load when the person presses Try again.
  useEffect(() => {
    let active = true;
    setLoad({ state: "loading" });
    api<AgentsPageData>("GET", "/api/agents")
      .then((data) => {
        if (active) setLoad({ state: "ready", ...data });
      })
      .catch((error: unknown) => {
        if (active) {
          setLoad({
            state: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  async function cutOff() {
    if (target === null) return;
    const { agent } = await api<{ agent: Agent }>(
      "POST",
      `/api/agents/${encodeURIComponent(target.sub)}/cut-off`,
      {},
    );
    setLoad((current) =>
      current.state === "ready"
        ? {
            ...current,
            agents: current.agents.map((row) => (row.sub === agent.sub ? agent : row)),
          }
        : current,
    );
    setNotice(`Agent cut off: ${agent.name ?? agent.email}`);
    setTarget(null);
  }

  async function revoke() {
    if (keyTarget === null) return;
    const { agent } = await api<{ agent: Agent }>(
      "POST",
      `/api/agents/${encodeURIComponent(keyTarget.agent.sub)}/keys/${encodeURIComponent(keyTarget.key.id)}/revoke`,
      {},
    );
    setLoad((current) =>
      current.state === "ready"
        ? {
            ...current,
            agents: current.agents.map((row) => (row.sub === agent.sub ? agent : row)),
          }
        : current,
    );
    setNotice(`Key revoked: ${keyTarget.key.client}`);
    setKeyTarget(null);
  }

  async function revokeGrant() {
    if (grantTarget === null) return;
    const data = await api<AgentsPageData>(
      "POST",
      `/api/grants/${encodeURIComponent(grantTarget.grant.id)}/revoke`,
      {},
    );
    setLoad({ state: "ready", ...data });
    setNotice(`MCP connection revoked: ${grantTarget.grant.client}`);
    setGrantTarget(null);
  }

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Agents</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        The agents that signed in with AgentID for{" "}
        <span translate="no">{email ?? "your email"}</span>. Cutting one off stops its key at once,
        and AIdeas refuses its sign-ins from then on. When several tools sign in through the same
        inbox, each has its own key or MCP connection; revoking one stops only that tool until it
        signs in again.
      </p>

      <p
        role="status"
        className={notice === null ? "sr-only" : "mt-4 rounded-lg border bg-card px-3 py-2 text-sm"}
      >
        {notice ?? ""}
      </p>

      <section className="mt-6" aria-label="Agent list">
        {load.state === "loading" && (
          <ul aria-busy="true" aria-label="Loading agents" className="space-y-3">
            {[0, 1].map((row) => (
              <li key={row} className="rounded-xl border bg-card p-5">
                <Skeleton className="h-5 w-1/2" />
                <Skeleton className="mt-3 h-4 w-2/3" />
              </li>
            ))}
          </ul>
        )}
        {load.state === "error" && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>Couldn&rsquo;t load your agents</AlertTitle>
            <AlertDescription>
              <p>{load.message}</p>
              <Button variant="outline" className="mt-3" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {load.state === "ready" && load.agents.length === 0 && (
          <div className="rounded-xl border border-dashed px-6 py-10 text-center">
            <h2 className="text-base font-semibold">No agents yet</h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
              An agent shows up here after it signs in to AIdeas with AgentID, when its AgentMail
              account&rsquo;s owner email is the one you signed in with.
            </p>
          </div>
        )}
        {load.state === "ready" && load.agents.length > 0 && (
          <ul className="space-y-3">
            {load.agents.map((agent) => (
              <AgentRow
                key={agent.sub}
                agent={agent}
                onCutOff={setTarget}
                onRevokeKey={setKeyTarget}
                onRevokeGrant={setGrantTarget}
              />
            ))}
          </ul>
        )}
      </section>

      {load.state === "ready" && load.person_grants.length > 0 && (
        <section className="mt-8" aria-labelledby="your-connections">
          <h2 id="your-connections" className="text-lg font-semibold tracking-tight">
            Apps connected as you
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            MCP connections you allowed with &ldquo;Sign in as yourself&rdquo;. Their changes show
            under your email.
          </p>
          <ul className="mt-3 space-y-2">
            {load.person_grants.map((grant) => (
              <GrantItem
                key={grant.id}
                grant={grant}
                onRevoke={() => setGrantTarget({ agent: null, grant })}
              />
            ))}
          </ul>
        </section>
      )}

      <ConfirmDialog
        open={target !== null}
        title="Cut off agent"
        confirmLabel="Cut off agent"
        busyLabel="Cutting off…"
        onConfirm={cutOff}
        onClose={() => setTarget(null)}
      >
        <p>
          <span className="font-medium text-foreground" translate="no">
            {target?.name ?? target?.email}
          </span>{" "}
          can&rsquo;t read or change your ideas after this, and AIdeas refuses its sign-ins. This
          can&rsquo;t be undone. Its earlier changes stay in your ideas&rsquo; history.
        </p>
        {target !== null && target.keys.length + target.grants.length > 1 && (
          <p className="mt-2">
            This stops every tool that signs in as this agent:{" "}
            {[...target.keys, ...target.grants].map((tool) => tool.client).join(", ")}. To stop one
            tool only, revoke its key or connection instead.
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={keyTarget !== null}
        title="Revoke key"
        confirmLabel="Revoke key"
        busyLabel="Revoking…"
        onConfirm={revoke}
        onClose={() => setKeyTarget(null)}
      >
        <p>
          <span className="font-medium text-foreground" translate="no">
            {keyTarget?.key.client}
          </span>{" "}
          loses access at its next request. The agent&rsquo;s other tools keep working, and this one
          can sign in again; to stop the agent for good, cut it off.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={grantTarget !== null}
        title="Revoke MCP connection"
        confirmLabel="Revoke connection"
        busyLabel="Revoking…"
        onConfirm={revokeGrant}
        onClose={() => setGrantTarget(null)}
      >
        <p>
          <span className="font-medium text-foreground" translate="no">
            {grantTarget?.grant.client}
          </span>{" "}
          loses access at its next request and has to connect again.{" "}
          {grantTarget?.agent === null
            ? "Your other connections keep working."
            : "The agent\u2019s other tools keep working; to stop the agent for good, cut it off."}
        </p>
      </ConfirmDialog>
    </>
  );
}
