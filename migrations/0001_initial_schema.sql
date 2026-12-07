-- AIdeas schema: every table in SPEC section 4.
-- Applied by `npm run db:migrate`. Never edit a migration after it has been applied
-- anywhere; add the next numbered file instead.

-- The human an agent belongs to, identified by a verified email (ADR-008).
create table owners (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email) and email <> ''),
  created_at timestamptz not null default now()
);

-- An AI agent signed in with AgentID as itself. `sub` is AgentID's subject (its inbox).
create table agents (
  sub text primary key,
  email text not null,
  name text,
  owner_id uuid not null references owners (id),
  owner_sub text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- Set by the person on the web; every key and grant of this agent then fails.
  cut_off_at timestamptz
);
create index agents_owner_id_idx on agents (owner_id);

-- A Neon Auth user linked to its owner.
create table persons (
  neon_user_id text primary key,
  owner_id uuid not null references owners (id),
  email text not null
);
create index persons_owner_id_idx on persons (owner_id);

-- An agent key `aid1.<id>.<secret>`. Only the SHA-256 of the secret is stored, as hex.
create table agent_keys (
  id text primary key,
  agent_sub text not null references agents (sub),
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null check (
    cardinality(scopes) > 0 and scopes <@ array['ideas:read', 'ideas:write']::text[]
  ),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index agent_keys_agent_sub_idx on agent_keys (agent_sub);

-- A sign-in started by an agent; lasts 10 minutes (SPEC rule 3).
create table agent_logins (
  id uuid primary key default gen_random_uuid(),
  -- SHA-256 (hex) of the poll secret.
  poll_hash text not null unique,
  -- The OIDC `state` parameter sent to AgentID.
  state text not null unique,
  nonce text not null,
  -- The PKCE verifier, sealed with the cookie-sealing key before it is stored.
  code_verifier text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  completed_agent_sub text references agents (sub),
  key_collected_at timestamptz
);
create index agent_logins_expires_at_idx on agent_logins (expires_at);

-- An idea, private to its owner (ADR-009).
create table ideas (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references owners (id),
  title text not null check (char_length(title) between 1 and 120),
  pitch text not null default '' check (char_length(pitch) <= 280),
  status text not null default 'idea'
    check (status in ('idea', 'planned', 'in_progress', 'done', 'dropped')),
  tags text[] not null default '{}' check (cardinality(tags) <= 20),
  notes text not null default '',
  next_step text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Soft delete by a person; purged for good after 30 days (SPEC rule 7).
  deleted_at timestamptz,
  check (char_length(notes) + char_length(next_step) <= 20000)
);
create index ideas_owner_updated_idx on ideas (owner_id, updated_at desc) where deleted_at is null;
create index ideas_tags_idx on ideas using gin (tags);

-- A labelled URL attached to an idea.
create table links (
  id uuid primary key default gen_random_uuid(),
  idea_id uuid not null references ideas (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 40),
  url text not null check (url ~* '^https?://'),
  position integer not null check (position >= 0)
);
create index links_idea_id_idx on links (idea_id, position);

-- One recorded edit to an idea, written in the same transaction as the edit.
create table changes (
  id uuid primary key default gen_random_uuid(),
  idea_id uuid not null references ideas (id) on delete cascade,
  owner_id uuid not null references owners (id),
  actor_kind text not null check (actor_kind in ('agent', 'person')),
  -- An agent's `sub` or a person's `neon_user_id`, depending on actor_kind.
  actor_id text not null,
  summary text not null,
  diff jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index changes_idea_at_idx on changes (idea_id, at desc);
create index changes_owner_at_idx on changes (owner_id, at desc);
