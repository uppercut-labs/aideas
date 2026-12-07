-- AID-002: agent sign-in with AgentID.

-- Why an agent login failed, so the agent polling it hears the reason (SPEC rules 1 and 4)
-- instead of waiting for the login to expire.
alter table agent_logins
  add column failure_code text
    check (failure_code in ('owner_email_missing', 'agent_cut_off', 'sign_in_failed'));

-- Counters for @uppercut-labs/fixed-window-limit (SPEC rule 9), as its postgresCounterSchema()
-- creates them: windows in epoch milliseconds, keys are HMAC fingerprints, never raw addresses.
create table fixed_window_counters (
  partition text not null,
  key text not null,
  window_start bigint not null,
  expires_at bigint not null,
  count integer not null,
  primary key (partition, key, window_start)
);
create index fixed_window_counters_expires_at_idx on fixed_window_counters (expires_at);
