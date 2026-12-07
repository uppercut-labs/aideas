/**
 * The person's view of their ideas and agents, read through the same domain functions the
 * person's routes call (`GET /api/agents`, `GET /api/ideas`, `GET /api/ideas/:id/changes`, which
 * the web app shows), straight from the database. The end-to-end suite uses it because a person's
 * session needs the sign-in link Neon Auth emails to the owner. Read-only.
 */
import { neon } from "@neondatabase/serverless";
import { type AgentSummary, listAgents } from "../../src/agents.ts";
import { type Change, type Idea, listChanges, listIdeas } from "../../src/ideas.ts";

export interface PersonView {
  ownerId: string;
  agents: AgentSummary[];
  /** Every idea of the owner that isn't deleted, newest first. */
  ideas: Idea[];
  /** The "not built yet" list (status idea, planned or in_progress). */
  notBuilt: Idea[];
  /** Each idea's Changes, newest first, by idea ID. */
  changes: Record<string, Change[]>;
}

export async function readPersonView(
  databaseUrl: string,
  ownerEmail: string,
  ideaIds: readonly string[],
): Promise<PersonView> {
  const query = neon(databaseUrl);
  const owners = (await query`
    select id from owners where email = ${ownerEmail.trim().toLowerCase()}
  `) as { id: string }[];
  const ownerId = owners[0]?.id;
  if (ownerId === undefined) {
    throw new Error("No owner with the agents' owner email in this database.");
  }
  const changes: Record<string, Change[]> = {};
  for (const id of ideaIds) {
    changes[id] = await listChanges(query, ownerId, id);
  }
  return {
    ownerId,
    agents: await listAgents(query, ownerId),
    ideas: await listIdeas(query, ownerId, {}),
    notBuilt: await listIdeas(query, ownerId, { notBuilt: true }),
    changes,
  };
}
