-- ADR-015: every agent signs in through one shared AgentMail inbox, so AgentID sees one agent.
-- Each agent key carries the client label of the tool that signed in (claude-code, codex,
-- cursor, grok, ...), a new sign-in revokes only that agent's older keys with the same label,
-- and every Change an agent makes records the label of the key it used.

-- A lowercase slug of 1 to 32 characters: letters, digits and single hyphens between them.
-- 'unlabeled' is what a sign-in that names no client gets.
alter table agent_logins
  add column client text not null default 'unlabeled'
    check (char_length(client) <= 32 and client ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

alter table agent_keys
  add column client text not null default 'unlabeled'
    check (char_length(client) <= 32 and client ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- The label of the agent key behind an agent's Change. Null for a person's Change, and for
-- agents' Changes recorded before this migration.
alter table changes
  add column client text
    check (char_length(client) <= 32 and client ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  add constraint changes_client_only_for_agents check (actor_kind = 'agent' or client is null);
