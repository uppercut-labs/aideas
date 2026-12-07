-- AID-005: the MCP connector. AIdeas is its own OAuth 2.1 authorization server
-- (@cloudflare/workers-oauth-provider, tokens and client registrations in the OAUTH_KV namespace).
-- Each grant it issues also has a row here: who it acts for (an agent through AgentID, or the
-- person through Neon Auth), the client label of the MCP client that asked for it (ADR-015), and
-- whether it still works. Every MCP request reads this row, so revoking a grant or cutting off its
-- agent takes effect at once, whatever the tokens in KV say.
create table mcp_grants (
  -- Also the grant's user ID in OAUTH_KV, so each library grant maps to exactly one row.
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references owners (id),
  actor_kind text not null check (actor_kind in ('agent', 'person')),
  -- The agent behind an agent grant (Continue with AgentID).
  agent_sub text references agents (sub),
  -- The person behind a person grant (Sign in as yourself).
  neon_user_id text references persons (neon_user_id),
  -- The MCP client's registered name as a client label (src/client-label.ts).
  client text not null
    check (char_length(client) <= 32 and client ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  -- The OAuth client: its client ID (a registration ID or a Client ID Metadata Document URL) and
  -- the name it registered, as shown on the authorization page.
  oauth_client_id text not null check (char_length(oauth_client_id) between 1 and 2048),
  oauth_client_name text not null check (char_length(oauth_client_name) between 1 and 200),
  scopes text[] not null check (
    cardinality(scopes) > 0 and scopes <@ array['ideas:read', 'ideas:write']::text[]
  ),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  check (
    (actor_kind = 'agent' and agent_sub is not null and neon_user_id is null)
    or (actor_kind = 'person' and neon_user_id is not null and agent_sub is null)
  )
);
create index mcp_grants_agent_sub_idx on mcp_grants (agent_sub) where agent_sub is not null;
create index mcp_grants_owner_id_idx on mcp_grants (owner_id);
