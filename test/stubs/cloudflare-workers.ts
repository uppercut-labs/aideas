/**
 * Node has no `cloudflare:workers` module. @cloudflare/workers-oauth-provider imports
 * WorkerEntrypoint from it only to recognise class-based handlers, which AIdeas doesn't use, so
 * the tests alias the module to this stand-in (vitest.config.ts).
 */
export class WorkerEntrypoint {}
