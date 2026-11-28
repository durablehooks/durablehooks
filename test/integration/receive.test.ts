/**
 * The whole stack, run locally the way `bun run dev` runs it: the three
 * Workers in workerd, the environment object on local SQLite. A webhook goes
 * in through the ingest Worker and is read back through the API, with the
 * client the CLI uses. No Cloudflare account is touched.
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api } from "@durablehooks/api/Api";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import * as Test from "@alchemy.run/test/Bun";
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import Stack from "../../alchemy.run.ts";

// Ports of their own, so the suite can run while `bun run dev` is up.
process.env["DURABLEHOOKS_DEV_INGEST_PORT"] ??= "4500";
process.env["DURABLEHOOKS_DEV_API_PORT"] ??= "4501";
process.env["DURABLEHOOKS_DEV_WEB_PORT"] ??= "4502";
process.env["DURABLEHOOKS_DEV_ADMIN_PORT"] ??= "4503";
// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";
// Built as a deploy builds it, whatever the shell running the tests says.
process.env["DURABLEHOOKS_DEVTOOLS"] = "false";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

/** A new environment per test: each gets its own, empty object. */
const newEnvironment = EnvironmentId.generate.pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
);

test(
  "a webhook sent to ingest is stored, listed and read back unchanged",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* HttpApiClient.make(Api, { baseUrl: apiUrl });
    // Not valid UTF-8, so a body that was re-encoded as text would differ.
    const body = new Uint8Array([123, 0, 255, 254, 16, 128, 125]);

    // Wait for the Workers to be up: an empty environment lists nothing.
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/requests`,
    );
    const accepted = yield* HttpClient.execute(
      HttpClientRequest.post(
        `${ingestUrl}/in/${environmentId}/stripe/events?attempt=1`,
      ).pipe(
        HttpClientRequest.setHeader("x-signature", "abc"),
        HttpClientRequest.bodyUint8Array(body, "application/octet-stream"),
      ),
    );
    expect(accepted.status).toBe(200);
    const { id } = (yield* accepted.json) as { id: string };

    const page = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    expect(page.items.map((item) => String(item.id))).toEqual([id]);
    expect(page.next).toBeNull();

    const [summary] = page.items;
    if (summary === undefined) throw new Error("unreachable");
    const stored = yield* api.requests.get({
      params: { environmentId, requestId: summary.id },
    });
    expect(stored.method).toBe("POST");
    expect(stored.path).toBe("/stripe/events");
    expect(stored.query).toBe("attempt=1");
    expect(stored.headers["x-signature"]).toBe("abc");
    expect(stored.body).toEqual(body);
  }),
  { timeout: 120_000 },
);

test(
  "one environment never sees another's requests",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const mine = yield* newEnvironment;
    const theirs = yield* newEnvironment;
    const api = yield* HttpApiClient.make(Api, { baseUrl: apiUrl });

    const accepted = yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${theirs}/hook`),
    );
    expect(accepted.status).toBe(200);

    const page = yield* api.requests.list({
      params: { environmentId: mine },
      query: {},
    });
    expect(page.items).toEqual([]);
  }),
  { timeout: 120_000 },
);

test(
  "with sign-in off, the address local is the local environment",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const api = yield* HttpApiClient.make(Api, { baseUrl: apiUrl });

    const accepted = yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/local/hook`),
    );
    const { id } = (yield* accepted.json) as { id: string };
    const page = yield* api.requests.list({
      params: { environmentId: EnvironmentId.local },
      query: {},
    });

    expect(accepted.status).toBe(200);
    expect(page.items.map((item) => String(item.id))).toContain(id);
  }),
  { timeout: 120_000 },
);

test(
  "ingest refuses what it cannot route",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const client = yield* HttpClient.HttpClient;

    const notIngest = yield* client.post(`${ingestUrl}/elsewhere`);
    const badEnvironment = yield* client.post(`${ingestUrl}/in/nonsense/x`);
    const badMethod = yield* HttpClient.execute(
      HttpClientRequest.make("TRACE")(`${ingestUrl}/in/${environmentId}/x`),
    );

    expect(notIngest.status).toBe(404);
    expect(badEnvironment.status).toBe(404);
    expect(badMethod.status).toBe(405);
  }),
  { timeout: 120_000 },
);

test(
  "the web origin serves the site, the docs and the dashboard, and passes the API on to the API Worker",
  Effect.gen(function* () {
    const { webUrl, ingestUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    // The client the dashboard uses, pointed where the dashboard is served.
    const api = yield* HttpApiClient.make(Api, { baseUrl: webUrl });
    yield* Test.getWhenReady(`${webUrl}/v1/whoami`);

    const page = yield* HttpClient.get(
      `${webUrl}/app/env/${environmentId}/requests`,
    );
    const html = yield* page.text;
    const script = yield* HttpClient.get(`${webUrl}/assets/main.js`);
    const bundle = yield* script.text;
    const styles = yield* HttpClient.get(`${webUrl}/assets/main.css`);
    const missing = yield* HttpClient.get(`${webUrl}/assets/nope.js`);
    const site = yield* HttpClient.get(`${webUrl}/`);
    const home = yield* site.text;
    // The docs are compiled at build time and bundled into the Worker.
    const docsPage = yield* HttpClient.get(`${webUrl}/docs/deliveries`);
    const docs = yield* docsPage.text;
    const llms = yield* HttpClient.get(`${webUrl}/docs/llms.txt`);
    const llmsText = yield* llms.text;
    const docsScript = yield* HttpClient.get(`${webUrl}/assets/docs.js`);
    const searchIndex = yield* HttpClient.get(
      `${webUrl}/assets/docs-search.json`,
    );
    const searchEntries = yield* searchIndex.text;
    const who = yield* api.session.whoami();
    yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${environmentId}/stripe`),
    );
    const listed = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });

    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(html).toContain('<div id="app"></div>');
    // Where ingest is, the API says, on this origin as on its own.
    expect((yield* api.addresses.get()).ingest).toBe(ingestUrl);
    expect(script.status).toBe(200);
    expect(script.headers["content-type"]).toContain("javascript");
    // Built without the devtools, as every stack but `bun run dev` is.
    expect(bundle).not.toContain("Effect UI inspector");
    expect(page.headers["content-security-policy"]).not.toContain("127.0.0.1");
    expect(styles.headers["content-type"]).toContain("text/css");
    expect(missing.status).toBe(404);
    // The site is rendered inside the Worker. Its head is what a bundle
    // that dropped Effect UI's head support would be missing.
    expect(site.status).toBe(200);
    expect(home).toContain('<html lang="en"');
    expect(home).toMatch(/<title[^>]*>Durablehooks: receive and send/);
    expect(home).toContain('<meta name="description"');
    expect(home).toContain('href="/assets/main.css"');
    expect(home).not.toContain("<script");
    expect(docsPage.status).toBe(200);
    expect(docs).toMatch(/<title[^>]*>Deliveries · Durablehooks docs<\/title>/);
    expect(docs).toContain('<h1 class="');
    expect(docs).toContain("x-durablehooks-delivery-id");
    expect(docs).toContain('<span class="text-docs-syntax-function">dh</span>');
    expect(docs).toContain('<script defer src="/assets/docs.js"></script>');
    expect(docsPage.headers["content-security-policy"]).toContain(
      "script-src 'self'",
    );
    expect(docsScript.status).toBe(200);
    expect(docsScript.headers["content-type"]).toContain("javascript");
    expect(searchIndex.status).toBe(200);
    expect(searchEntries).toContain('"/docs/deliveries#retries"');
    expect(llms.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(llmsText).toContain("- [Introduction](/docs)");
    expect(who._tag).toBe("Anyone");
    expect(listed.items.map((item) => item.path)).toEqual(["/stripe"]);
  }),
  { timeout: 120_000 },
);
