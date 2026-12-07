import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { ApiError, type ErrorBody } from "../src/errors.ts";
import { testEnv } from "./helpers.ts";

describe("landing page", () => {
  it("serves HTML with a plain heading", async () => {
    const response = await createApp().request("/", {}, testEnv());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    const html = await response.text();
    expect(html).toContain("<h1>AIdeas</h1>");
    expect(html).toContain('<link rel="stylesheet" href="/styles.css">');
  });
});

describe("unknown paths", () => {
  it("answers an unknown API path with the JSON not_found error", async () => {
    const response = await createApp().request("/api/nothing-here", {}, testEnv());
    expect(response.status).toBe(404);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe("not_found");
  });

  it("hands any other path to the static assets", async () => {
    const env = testEnv({
      ASSETS: {
        fetch: async (input: RequestInfo | URL) =>
          new Response(
            `asset ${new URL(String(input instanceof Request ? input.url : input)).pathname}`,
          ),
      } as unknown as Fetcher,
    });
    const response = await createApp().request("/styles.css", {}, env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("asset /styles.css");
  });
});

describe("the 404 page", () => {
  it("answers an unknown page with a real HTML 404 in the site's style, linking home and the guide", async () => {
    const response = await createApp().request("/no-such-page", {}, testEnv());
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
    const html = await response.text();
    expect(html).toContain("<h1>Page not found</h1>");
    expect(html).toContain('<a href="/">AIdeas home page</a>');
    expect(html).toContain('<a href="/agent">agent guide</a>');
    expect(html).toContain('<link rel="stylesheet" href="/styles.css">');
    expect(html).toContain('<meta name="robots" content="noindex">');
  });

  it("keeps the JSON 404 for unknown API paths and passes other methods through", async () => {
    const api = await createApp().request("/api/no-such-route", {}, testEnv());
    expect(api.headers.get("content-type")).toMatch(/^application\/json/);
    const post = await createApp().request("/no-such-page", { method: "POST" }, testEnv());
    expect(post.status).toBe(404);
    expect(await post.text()).toBe("asset not found");
  });
});

describe("errors", () => {
  it("turns an ApiError into its status and JSON body", async () => {
    const app = createApp();
    app.get("/api/test-invalid", () => {
      throw new ApiError(400, "invalid_field", "Title is too long.", "title");
    });
    const response = await app.request("/api/test-invalid", {}, testEnv());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_field", message: "Title is too long.", field: "title" },
    });
  });

  it("hides the details of an unexpected error", async () => {
    const app = createApp();
    app.get("/api/test-crash", () => {
      throw new Error("secret internal detail");
    });
    const logged: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const response = await app.request("/api/test-crash", {}, testEnv());
      expect(response.status).toBe(500);
      const body = (await response.json()) as ErrorBody;
      expect(body.error.code).toBe("internal_error");
      expect(JSON.stringify(body)).not.toContain("secret internal detail");
      expect(logged).toHaveLength(1);
    } finally {
      console.error = original;
    }
  });
});
