/**
 * Ideas (SPEC rules 6 to 8): validation, owner-scoped reads, and writes that record a Change
 * in the same transaction. One domain layer for REST (ideas-routes.ts) and, from AID-005, MCP.
 *
 * Every query filters by the caller's owner, so another owner's idea is simply not found.
 */
import type { NeonQueryFunction } from "@neondatabase/serverless";
import { ApiError } from "./errors.ts";

type Query = NeonQueryFunction<false, false>;

export const STATUSES = ["idea", "planned", "in_progress", "done", "dropped"] as const;
export type Status = (typeof STATUSES)[number];

/** "Not built yet" (glossary): derived from the status, never stored. */
export const NOT_BUILT_STATUSES: readonly Status[] = ["idea", "planned", "in_progress"];

/** SPEC rule 6, plus a URL length cap and a search length cap of our own. */
export const LIMITS = {
  title: 120,
  pitch: 280,
  notesAndNextStep: 20_000,
  tags: 20,
  tag: 32,
  links: 20,
  linkLabel: 40,
  linkUrl: 2048,
  query: 200,
} as const;

export interface Link {
  label: string;
  url: string;
}

/** The fields a caller can set. */
export interface IdeaFields {
  title: string;
  pitch: string;
  status: Status;
  tags: string[];
  notes: string;
  next_step: string;
  links: Link[];
}

export type FieldName = keyof IdeaFields;
const FIELD_NAMES: readonly FieldName[] = [
  "title",
  "pitch",
  "status",
  "tags",
  "notes",
  "next_step",
  "links",
];

/** Who makes a change. People arrive with AID-004; agents sign in with AgentID. */
export type Actor =
  | { kind: "agent"; ownerId: string; id: string; client: string }
  | { kind: "person"; ownerId: string; id: string };

/**
 * The agent or person named on a Change. An agent's `client` is the label of the key it used
 * (ADR-015), or null for Changes recorded before labels existed.
 */
export type ChangeActor =
  | { kind: "agent"; sub: string; email: string | null; name: string | null; client: string | null }
  | { kind: "person"; email: string | null };

/** The client label to store on a Change: the key's label for an agent, null for a person. */
function actorClient(actor: Actor): string | null {
  return actor.kind === "agent" ? actor.client : null;
}

export interface Change {
  id: string;
  idea_id: string;
  at: string;
  actor: ChangeActor;
  summary: string;
  diff: Record<string, { from: unknown; to: unknown }>;
}

export interface Idea extends IdeaFields {
  id: string;
  not_built: boolean;
  created_at: string;
  updated_at: string;
  last_change: Change | null;
}

export interface IdeaFilters {
  status?: Status;
  tag?: string;
  q?: string;
  notBuilt?: boolean;
}

// --- Validation -----------------------------------------------------------------------------

/** Characters as Postgres counts them (code points), so app and database limits agree. */
function length(text: string): number {
  return [...text].length;
}

function invalid(field: string, message: string): ApiError {
  return new ApiError(400, "invalid_field", message, field);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStatus(value: unknown): value is Status {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

/** A text field that may be empty; `null` clears it. */
function optionalText(value: unknown, field: string, max: number, trim: boolean): string {
  if (value === null) {
    return "";
  }
  if (typeof value !== "string") {
    throw invalid(field, `${field} must be a string.`);
  }
  const text = trim ? value.trim() : value;
  if (length(text) > max) {
    throw invalid(field, `${field} is ${length(text)} characters; the limit is ${max}.`);
  }
  return text;
}

function parseTitle(value: unknown): string {
  if (typeof value !== "string") {
    throw invalid("title", "title must be a string of 1 to 120 characters.");
  }
  const title = value.trim();
  if (length(title) < 1 || length(title) > LIMITS.title) {
    throw invalid(
      "title",
      `title must be 1 to ${LIMITS.title} characters; it is ${length(title)}.`,
    );
  }
  return title;
}

function parseStatus(value: unknown, field = "status"): Status {
  if (!isStatus(value)) {
    throw invalid(field, `${field} must be one of ${STATUSES.join(", ")}.`);
  }
  return value;
}

/** One tag, trimmed and lowercased (SPEC rule 6). */
export function normalizeTag(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw invalid(field, `${field} must be a string.`);
  }
  const tag = value.trim().toLowerCase();
  if (length(tag) < 1 || length(tag) > LIMITS.tag) {
    throw invalid(field, `A tag is 1 to ${LIMITS.tag} characters; ${field} is ${length(tag)}.`);
  }
  return tag;
}

function parseTags(value: unknown): string[] {
  if (value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw invalid("tags", "tags must be an array of strings.");
  }
  const tags: string[] = [];
  for (const [index, item] of value.entries()) {
    const tag = normalizeTag(item, `tags[${index}]`);
    if (!tags.includes(tag)) {
      tags.push(tag);
    }
  }
  if (tags.length > LIMITS.tags) {
    throw invalid("tags", `An idea has up to ${LIMITS.tags} tags; this has ${tags.length}.`);
  }
  return tags;
}

function parseUrl(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw invalid(field, `${field} must be a string.`);
  }
  const text = value.trim();
  if (length(text) > LIMITS.linkUrl) {
    throw invalid(field, `${field} is longer than ${LIMITS.linkUrl} characters.`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid(field, `${field} is not a valid URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw invalid(field, `${field} must be an https: or http: URL.`);
  }
  return text;
}

function parseLinks(value: unknown): Link[] {
  if (value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw invalid("links", 'links must be an array of { "label", "url" } objects.');
  }
  if (value.length > LIMITS.links) {
    throw invalid("links", `An idea has up to ${LIMITS.links} links; this has ${value.length}.`);
  }
  return value.map((item, index) => {
    const field = `links[${index}]`;
    if (!isRecord(item)) {
      throw invalid(field, `${field} must be a { "label", "url" } object.`);
    }
    for (const key of Object.keys(item)) {
      if (key !== "label" && key !== "url") {
        throw invalid(`${field}.${key}`, `${field} has an unknown field "${key}".`);
      }
    }
    const labelField = `${field}.label`;
    if (typeof item["label"] !== "string") {
      throw invalid(labelField, `${labelField} must be a string.`);
    }
    const label = item["label"].trim();
    if (length(label) < 1 || length(label) > LIMITS.linkLabel) {
      throw invalid(
        labelField,
        `A link label is 1 to ${LIMITS.linkLabel} characters; ${labelField} is ${length(label)}.`,
      );
    }
    return { label, url: parseUrl(item["url"], `${field}.url`) };
  });
}

/**
 * Checks a create or update body and returns only the fields it sets. A create needs a title;
 * an update needs at least one field. Unknown fields are refused, so typos don't pass silently.
 */
export function parseIdeaInput(body: unknown, mode: "create" | "update"): Partial<IdeaFields> {
  if (!isRecord(body)) {
    throw invalid("body", "Send a JSON object with the idea's fields.");
  }
  for (const key of Object.keys(body)) {
    if (!(FIELD_NAMES as readonly string[]).includes(key)) {
      throw invalid(key, `Unknown field "${key}". Fields: ${FIELD_NAMES.join(", ")}.`);
    }
  }
  const input: Partial<IdeaFields> = {};
  if ("title" in body) input.title = parseTitle(body["title"]);
  if ("pitch" in body) input.pitch = optionalText(body["pitch"], "pitch", LIMITS.pitch, true);
  if ("status" in body) input.status = parseStatus(body["status"]);
  if ("tags" in body) input.tags = parseTags(body["tags"]);
  if ("notes" in body) {
    input.notes = optionalText(body["notes"], "notes", LIMITS.notesAndNextStep, false);
  }
  if ("next_step" in body) {
    input.next_step = optionalText(body["next_step"], "next_step", LIMITS.notesAndNextStep, true);
  }
  if ("links" in body) input.links = parseLinks(body["links"]);

  if (mode === "create" && input.title === undefined) {
    throw invalid("title", "title is required.");
  }
  if (mode === "update" && Object.keys(input).length === 0) {
    throw invalid("body", `Send at least one field to change: ${FIELD_NAMES.join(", ")}.`);
  }
  return input;
}

const EMPTY: Omit<IdeaFields, "title"> = {
  pitch: "",
  status: "idea",
  tags: [],
  notes: "",
  next_step: "",
  links: [],
};

/** Applies `input` to `base` and checks the limit that spans two fields (SPEC rule 6). */
export function applyInput(base: IdeaFields, input: Partial<IdeaFields>): IdeaFields {
  const next: IdeaFields = { ...base, ...input };
  const combined = length(next.notes) + length(next.next_step);
  if (combined > LIMITS.notesAndNextStep) {
    throw invalid(
      input.notes !== undefined ? "notes" : "next_step",
      `notes and next_step are ${combined} characters together; the limit is ${LIMITS.notesAndNextStep}.`,
    );
  }
  return next;
}

/** Parses the list filters from query parameters (`status`, `tag`, `q`, `not_built`). */
export function parseFilters(params: {
  status: string | undefined;
  tag: string | undefined;
  q: string | undefined;
  not_built: string | undefined;
}): IdeaFilters {
  const filters: IdeaFilters = {};
  if (params.status !== undefined && params.status !== "") {
    filters.status = parseStatus(params.status);
  }
  if (params.tag !== undefined && params.tag !== "") {
    filters.tag = normalizeTag(params.tag, "tag");
  }
  if (params.q !== undefined && params.q.trim() !== "") {
    const q = params.q.trim();
    if (length(q) > LIMITS.query) {
      throw invalid("q", `q is longer than ${LIMITS.query} characters.`);
    }
    filters.q = q;
  }
  if (params.not_built !== undefined && params.not_built !== "") {
    if (params.not_built !== "true" && params.not_built !== "false") {
      throw invalid("not_built", "not_built must be true or false.");
    }
    if (params.not_built === "true") {
      filters.notBuilt = true;
    }
  }
  return filters;
}

// --- Changes --------------------------------------------------------------------------------

const FIELD_WORDS: Record<FieldName, string> = {
  title: "title",
  pitch: "pitch",
  status: "status",
  tags: "tags",
  notes: "notes",
  next_step: "next step",
  links: "links",
};

const STATUS_WORDS: Record<Status, string> = {
  idea: "Idea",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  dropped: "Dropped",
};

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The fields that differ between two versions, as `{ field: { from, to } }`. */
export function diffFields(
  before: IdeaFields | null,
  after: IdeaFields,
): Partial<Record<FieldName, { from: unknown; to: unknown }>> {
  const diff: Partial<Record<FieldName, { from: unknown; to: unknown }>> = {};
  for (const field of FIELD_NAMES) {
    const to = after[field];
    if (before === null) {
      // A new idea: record the title and every field set to something other than its default.
      if (field === "title" || !sameValue(to, EMPTY[field])) {
        diff[field] = { from: null, to };
      }
    } else if (!sameValue(before[field], to)) {
      diff[field] = { from: before[field], to };
    }
  }
  return diff;
}

function joinWords(words: string[]): string {
  if (words.length <= 1) {
    return words.join("");
  }
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** A one-line description of a Change, for people and agents reading the history. */
export function summarize(before: IdeaFields | null, after: IdeaFields): string {
  if (before === null) {
    return `Created "${after.title}".`;
  }
  const words = FIELD_NAMES.filter((field) => !sameValue(before[field], after[field])).map(
    (field) =>
      field === "status" ? `status to ${STATUS_WORDS[after.status]}` : FIELD_WORDS[field],
  );
  return `Changed ${joinWords(words)}.`;
}

// --- Database -------------------------------------------------------------------------------

interface IdeaRow {
  id: string;
  title: string;
  pitch: string;
  status: Status;
  tags: string[];
  notes: string;
  next_step: string;
  created_at: Date;
  updated_at: Date;
  /** `updated_at::text`, exact to the microsecond, for the optimistic update check. */
  version: string;
  links: Link[];
  last_change: ChangeRow | null;
}

interface ChangeRow {
  id: string;
  idea_id: string;
  at: string | Date;
  actor_kind: "agent" | "person";
  actor_id: string;
  client: string | null;
  agent_email: string | null;
  agent_name: string | null;
  person_email: string | null;
  summary: string;
  diff: Change["diff"];
}

function iso(value: string | Date): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toChange(row: ChangeRow): Change {
  const actor: ChangeActor =
    row.actor_kind === "agent"
      ? {
          kind: "agent",
          sub: row.actor_id,
          email: row.agent_email,
          name: row.agent_name,
          client: row.client,
        }
      : { kind: "person", email: row.person_email };
  return {
    id: row.id,
    idea_id: row.idea_id,
    at: iso(row.at),
    actor,
    summary: row.summary,
    diff: row.diff,
  };
}

function toIdea(row: IdeaRow): Idea {
  return {
    id: row.id,
    title: row.title,
    pitch: row.pitch,
    status: row.status,
    not_built: NOT_BUILT_STATUSES.includes(row.status),
    tags: row.tags,
    links: row.links,
    notes: row.notes,
    next_step: row.next_step,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    last_change: row.last_change === null ? null : toChange(row.last_change),
  };
}

function fieldsOf(idea: IdeaRow | Idea): IdeaFields {
  return {
    title: idea.title,
    pitch: idea.pitch,
    status: idea.status,
    tags: idea.tags,
    notes: idea.notes,
    next_step: idea.next_step,
    links: idea.links,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function notFound(): ApiError {
  return new ApiError(404, "not_found", "No idea with that ID.");
}

/** Escapes `%`, `_` and `\` so a search matches them literally under ILIKE. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, "\\$&")}%`;
}

/** Reads ideas of one owner, newest change first; `id` narrows it to one. */
async function selectIdeas(
  query: Query,
  ownerId: string,
  filters: IdeaFilters,
  id: string | null,
): Promise<IdeaRow[]> {
  const pattern = filters.q === undefined ? null : likePattern(filters.q);
  return (await query`
    select i.id, i.title, i.pitch, i.status, i.tags, i.notes, i.next_step,
           i.created_at, i.updated_at, i.updated_at::text as version,
           coalesce(
             (select json_agg(json_build_object('label', l.label, 'url', l.url) order by l.position)
                from links l where l.idea_id = i.id),
             '[]'::json
           ) as links,
           (select json_build_object(
                     'id', c.id, 'idea_id', c.idea_id, 'at', c.at, 'summary', c.summary,
                     'diff', c.diff, 'actor_kind', c.actor_kind, 'actor_id', c.actor_id,
                     'client', c.client, 'agent_email', a.email, 'agent_name', a.name, 'person_email', p.email)
              from changes c
              left join agents a on c.actor_kind = 'agent' and a.sub = c.actor_id
              left join persons p on c.actor_kind = 'person' and p.neon_user_id = c.actor_id
             where c.idea_id = i.id
             order by c.at desc, c.id desc
             limit 1) as last_change
      from ideas i
     where i.owner_id = ${ownerId}
       and i.deleted_at is null
       and (${id}::uuid is null or i.id = ${id}::uuid)
       and (${filters.status ?? null}::text is null or i.status = ${filters.status ?? null})
       and (${filters.tag ?? null}::text is null or i.tags @> array[${filters.tag ?? null}::text])
       and (${filters.notBuilt ?? false}::boolean is not true
            or i.status in ('idea', 'planned', 'in_progress'))
       and (${pattern}::text is null
            or i.title ilike ${pattern} or i.pitch ilike ${pattern}
            or i.notes ilike ${pattern} or i.next_step ilike ${pattern}
            or array_to_string(i.tags, ' ') ilike ${pattern})
     order by i.updated_at desc, i.id
  `) as IdeaRow[];
}

async function selectIdea(query: Query, ownerId: string, id: string): Promise<IdeaRow> {
  if (!UUID.test(id)) {
    throw notFound();
  }
  const row = (await selectIdeas(query, ownerId, {}, id.toLowerCase()))[0];
  if (row === undefined) {
    throw notFound();
  }
  return row;
}

export async function listIdeas(query: Query, ownerId: string, filters: IdeaFilters) {
  return (await selectIdeas(query, ownerId, filters, null)).map(toIdea);
}

export async function getIdea(query: Query, ownerId: string, id: string): Promise<Idea> {
  return toIdea(await selectIdea(query, ownerId, id));
}

/** Creates an idea, its links and its first Change in one transaction. */
export async function createIdea(
  query: Query,
  actor: Actor,
  input: Partial<IdeaFields>,
): Promise<Idea> {
  const fields = applyInput({ title: "", ...EMPTY }, input);
  const id = crypto.randomUUID();
  const diff = diffFields(null, fields);
  await query.transaction([
    query`
      insert into ideas (id, owner_id, title, pitch, status, tags, notes, next_step)
      values (${id}, ${actor.ownerId}, ${fields.title}, ${fields.pitch}, ${fields.status},
              ${fields.tags}::text[], ${fields.notes}, ${fields.next_step})
    `,
    query`
      insert into links (idea_id, label, url, position)
      select ${id}, x.label, x.url, x.ord - 1
        from unnest(${fields.links.map((link) => link.label)}::text[],
                    ${fields.links.map((link) => link.url)}::text[])
             with ordinality as x(label, url, ord)
    `,
    query`
      insert into changes (idea_id, owner_id, actor_kind, actor_id, client, summary, diff)
      values (${id}, ${actor.ownerId}, ${actor.kind}, ${actor.id}, ${actorClient(actor)},
              ${summarize(null, fields)}, ${JSON.stringify(diff)}::jsonb)
    `,
  ]);
  return getIdea(query, actor.ownerId, id);
}

/** How often an update re-reads the idea when another writer got there first. */
const UPDATE_ATTEMPTS = 3;

/**
 * Updates an idea and records the Change. The edit, the links and the Change are one SQL
 * statement, so they commit together; it only applies if the idea is still the version the diff
 * was computed from, and otherwise re-reads and tries again. An update that changes nothing
 * writes nothing.
 */
export async function updateIdea(
  query: Query,
  actor: Actor,
  id: string,
  input: Partial<IdeaFields>,
): Promise<Idea> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    const current = await selectIdea(query, actor.ownerId, id);
    const before = fieldsOf(current);
    const after = applyInput(before, input);
    const diff = diffFields(before, after);
    if (Object.keys(diff).length === 0) {
      return toIdea(current);
    }
    const replaceLinks = diff.links !== undefined;
    const rows = (await query`
      with updated as (
        update ideas
           set title = ${after.title}, pitch = ${after.pitch}, status = ${after.status},
               tags = ${after.tags}::text[], notes = ${after.notes}, next_step = ${after.next_step},
               updated_at = now()
         where id = ${current.id} and owner_id = ${actor.ownerId} and deleted_at is null
           and updated_at = ${current.version}::timestamptz
        returning id
      ), removed_links as (
        delete from links
         where ${replaceLinks}::boolean and idea_id in (select id from updated)
      ), added_links as (
        insert into links (idea_id, label, url, position)
        select u.id, x.label, x.url, x.ord - 1
          from updated u,
               unnest(${after.links.map((link) => link.label)}::text[],
                      ${after.links.map((link) => link.url)}::text[])
               with ordinality as x(label, url, ord)
         where ${replaceLinks}::boolean
      ), change as (
        insert into changes (idea_id, owner_id, actor_kind, actor_id, client, summary, diff)
        select u.id, ${actor.ownerId}, ${actor.kind}, ${actor.id}, ${actorClient(actor)},
               ${summarize(before, after)}, ${JSON.stringify(diff)}::jsonb
          from updated u
      )
      select count(*)::int as updated from updated
    `) as { updated: number }[];
    if (rows[0]?.updated === 1) {
      return getIdea(query, actor.ownerId, current.id);
    }
  }
  throw new ApiError(
    409,
    "conflict",
    "The idea kept changing while this update was saved. Read it again and retry.",
  );
}

/** The Changes of one idea, newest first. */
export async function listChanges(query: Query, ownerId: string, id: string): Promise<Change[]> {
  const idea = await selectIdea(query, ownerId, id);
  const rows = (await query`
    select c.id, c.idea_id, c.at, c.summary, c.diff, c.actor_kind, c.actor_id, c.client,
           a.email as agent_email, a.name as agent_name, p.email as person_email
      from changes c
      left join agents a on c.actor_kind = 'agent' and a.sub = c.actor_id
      left join persons p on c.actor_kind = 'person' and p.neon_user_id = c.actor_id
     where c.idea_id = ${idea.id} and c.owner_id = ${ownerId}
     order by c.at desc, c.id desc
  `) as ChangeRow[];
  return rows.map(toChange);
}

/** SPEC rule 7: a deleted idea is removed for good this long after it was deleted. */
export const PURGE_AFTER_DAYS = 30;

export interface DeletedIdea {
  id: string;
  deleted_at: string;
  /** When AIdeas removes it for good, with its links and Changes. */
  removed_after: string;
}

/**
 * Soft-deletes an idea for its owner and records the Change (SPEC rule 7); only people call this.
 * The same transaction removes, for every owner, the ideas deleted more than 30 days ago (their
 * links and Changes go with them). Pages Functions have no scheduled trigger, so purging happens
 * here; a deleted idea is never readable either way.
 */
export async function deleteIdea(query: Query, actor: Actor, id: string): Promise<DeletedIdea> {
  if (!UUID.test(id)) {
    throw notFound();
  }
  const [, deleted] = await query.transaction([
    query`
      delete from ideas
       where deleted_at < now() - make_interval(days => ${PURGE_AFTER_DAYS})
    `,
    query`
      with deleted as (
        update ideas set deleted_at = now()
         where id = ${id.toLowerCase()}::uuid and owner_id = ${actor.ownerId}
           and deleted_at is null
        returning id, title, deleted_at
      ), change as (
        insert into changes (idea_id, owner_id, actor_kind, actor_id, client, summary, diff)
        select d.id, ${actor.ownerId}, ${actor.kind}, ${actor.id}, ${actorClient(actor)},
               'Deleted "' || d.title || '".', '{}'::jsonb
          from deleted d
      )
      select id, deleted_at,
             deleted_at + make_interval(days => ${PURGE_AFTER_DAYS}) as removed_after
        from deleted
    `,
  ]);
  const row = (deleted as { id: string; deleted_at: Date; removed_after: Date }[])[0];
  if (row === undefined) {
    throw notFound();
  }
  return { id: row.id, deleted_at: iso(row.deleted_at), removed_after: iso(row.removed_after) };
}
