/**
 * An in-memory stand-in for a Workers KV namespace: the calls @cloudflare/workers-oauth-provider
 * makes (get as text or JSON, put with a TTL and metadata, delete, list by prefix with a cursor).
 * Expired entries disappear as KV's TTLs do.
 */
interface Entry {
  value: string;
  metadata: unknown;
  expiresAt: number | undefined;
}

export interface FakeKv {
  /** The namespace to put in Env as OAUTH_KV. */
  namespace: KVNamespace;
  /** Every live key, for assertions. */
  keys(): string[];
}

export function createFakeKv(now: () => number = () => Date.now()): FakeKv {
  const entries = new Map<string, Entry>();
  const live = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (entry !== undefined && entry.expiresAt !== undefined && entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  const read = (entry: Entry | undefined, type: unknown): unknown => {
    if (entry === undefined) {
      return null;
    }
    const kind = typeof type === "string" ? type : (type as { type?: string } | undefined)?.type;
    return kind === "json" ? JSON.parse(entry.value) : entry.value;
  };
  const namespace = {
    async get(key: string, type?: unknown) {
      return read(live(key), type);
    },
    async getWithMetadata(key: string, type?: unknown) {
      const entry = live(key);
      return { value: read(entry, type), metadata: entry?.metadata ?? null };
    },
    async put(
      key: string,
      value: string,
      options: { expirationTtl?: number; expiration?: number; metadata?: unknown } = {},
    ) {
      let expiresAt: number | undefined;
      if (options.expirationTtl !== undefined) {
        expiresAt = now() + options.expirationTtl * 1000;
      } else if (options.expiration !== undefined) {
        expiresAt = options.expiration * 1000;
      }
      entries.set(key, { value: String(value), metadata: options.metadata ?? null, expiresAt });
    },
    async delete(key: string) {
      entries.delete(key);
    },
    async list(options: { prefix?: string; cursor?: string; limit?: number } = {}) {
      const prefix = options.prefix ?? "";
      const names = [...entries.keys()].filter((key) => key.startsWith(prefix) && live(key)).sort();
      const start = options.cursor === undefined ? 0 : Number(options.cursor);
      const limit = options.limit ?? 1000;
      const page = names.slice(start, start + limit);
      const complete = start + limit >= names.length;
      return {
        keys: page.map((name) => {
          const entry = entries.get(name);
          return {
            name,
            metadata: entry?.metadata ?? undefined,
            expiration:
              entry?.expiresAt === undefined ? undefined : Math.floor(entry.expiresAt / 1000),
          };
        }),
        list_complete: complete,
        ...(complete ? {} : { cursor: String(start + limit) }),
        cacheStatus: null,
      };
    },
  };
  return {
    namespace: namespace as unknown as KVNamespace,
    keys: () => [...entries.keys()].filter((key) => live(key) !== undefined),
  };
}
