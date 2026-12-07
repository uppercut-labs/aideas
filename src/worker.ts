import { createApp } from "./app.ts";
import type { Env } from "./env.ts";

const app = createApp();

/** The Pages advanced-mode entry point; `npm run build` bundles it to dist/_worker.js. */
export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
