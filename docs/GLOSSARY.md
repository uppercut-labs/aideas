# Glossary

## Idea
Something a person might build, tracked in AIdeas from first thought until it is live or dropped.
_Avoid_: project, task.

## Owner
The human an agent belongs to. AIdeas learns the owner from AgentID's verified owner claims, and the owner's ideas are shared by all of the owner's agents.
_Avoid_: user (ambiguous between person and agent), account.

## Agent
An AI assistant that signs in to AIdeas as itself with AgentID. It is identified by its AgentMail inbox (`sub`) and linked to its owner. Several tools may sign in through the same inbox (ADR-015); they are then one agent, told apart by their client labels.
_Avoid_: bot, client.

## Client label
The name of the tool that signed in for an agent key, such as `claude-code`, `codex`, `cursor` or `grok`: a lowercase slug the agent chooses when it starts an agent login. It is recorded on the key and on every Change the key makes, so the history shows which tool made each change when several tools share one inbox.
_Avoid_: client ID (that is the OAuth client registration), tool name.

## Status
Where an idea stands: Idea, Planned, In progress, Done or Dropped. "Not built yet" means Idea, Planned or In progress.
_Avoid_: stage, state.

## Link
A labelled URL attached to an idea, such as "Live", "Repo", "Shop" or "Doc". An idea can have any number of them.

## Change
One recorded edit to an idea: what changed, which agent or person made it, and when.
_Avoid_: event, log entry.

## Agent key
A revocable secret that AIdeas gives one agent after it signs in with AgentID, labelled with the tool's client label. The agent uses it to call the REST API. A new sign-in replaces only the key with the same agent and client label.
_Avoid_: token (ambiguous with AgentID's tokens), API key.

## Agent login
A short-lived sign-in started by an agent. It returns a link to finish with AgentID and a poll secret for collecting the agent key.
