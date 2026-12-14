/**
 * The whole stack, run locally the way `bun run dev` runs it: the Workers
 * in workerd, the environment object on local SQLite. A webhook goes in
 * through the ingest Worker and is read back through the API, with the
 * client the CLI uses: every method a sender may use, a body at the limit
 * and one byte over it, a column or a search the API refuses, and the
 * deployment's retention reaching the object. The web Worker is checked
 * where only its bundle, as deployed, can be: what it renders and what it
 * passes on. No Cloudflare account is touched.
 *
 * What the object decides of a list (a request's event type, the columns
 * it reads, the search, paging newest first) is
 * `apps/environment/test/Listing.test.ts`'s, and what retention prunes
 * `apps/environment/test/Retention.test.ts`'s, on the object itself.
 */
import { expect } from "bun:test";
import { connect } from "node:net";
import * as Test from "@alchemy.run/test/Bun";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import * as Analytics from "@durablehooks/web/Analytics";
import * as Trial from "@durablehooks/api/Sandbox";
import * as Guest from "@durablehooks/api/GuestInbox";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it (the `open` lane, `Lanes.ts`): any
// environment can be used.

const { test, stack } = Stack.make();
const { newEnvironment, timeout } = Stack;

test(
  "a webhook sent to ingest is stored, listed and read back unchanged",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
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
  timeout,
);

test(
  "a column or a search the API cannot read is refused, and says why",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/requests`,
    );

    // A path it cannot read, and more columns than a list shows.
    const refused = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/requests?fields=${encodeURIComponent("data.*")}`,
    );
    expect(refused.status).toBe(400);
    expect(yield* refused.json).toMatchObject({
      _tag: "InvalidField",
      field: "data.*",
    });
    const tooMany = yield* api.requests
      .list({ params: { environmentId }, query: { fields: "a,b,c,d" } })
      .pipe(Effect.flip);
    expect(tooMany).toMatchObject({ _tag: "InvalidField" });

    // A search it cannot read names the term.
    const unread = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/requests?q=${encodeURIComponent("acme a..b:1")}`,
    );
    expect(unread.status).toBe(400);
    expect(yield* unread.json).toMatchObject({
      _tag: "InvalidSearch",
      term: "a..b:1",
    });
    const unclosed = yield* api.requests
      .list({ params: { environmentId }, query: { q: '"open' } })
      .pipe(Effect.flip);
    expect(unclosed).toMatchObject({ _tag: "InvalidSearch", term: '"open' });
  }),
  timeout,
);

test(
  "a deployment's retention reaches the object: a request stored asks for retention's wake-up",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    // The open lane keeps a month (`Lanes.ts`): read in the object's outer
    // Effect, where Alchemy binds it to the deployed Worker. Unset, the
    // object asks for no wake-up of retention's at all.
    yield* Stack.post(ingestUrl, environmentId, "/stripe");
    const keys = yield* Stack.eventually(
      Effect.sync(() => Stack.storedKeysOf(environmentId)),
      (stored) => stored.includes("durablehooks.wakeup.retention"),
      "the object asked for no wake-up of retention's",
    );
    expect(keys).toContain("durablehooks.wakeup.retention");
  }),
  timeout,
);

test(
  "one environment never sees another's requests",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const mine = yield* newEnvironment;
    const theirs = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);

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
  timeout,
);

test(
  "with sign-in off, the address local is the local environment",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const api = yield* Stack.client(apiUrl);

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
  timeout,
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
  timeout,
);

/** Sends `body` to ingest with `fetch` as it is, and answers status and text. */
const raw = (url: string, init: RequestInit) =>
  Effect.promise(async () => {
    const response = await fetch(url, init);
    return { status: response.status, text: await response.text() };
  });

/**
 * Sends ingest a POST's head alone, declaring `length` bytes of body and
 * sending none, and answers the status and text of what comes back. With
 * `fetch` the body would go too, and a server that answers by the declared
 * length closes the connection under the upload, so the client fails with
 * ECONNRESET whenever the close outruns its read of the answer (it did on
 * CI's two cores). Sending none also proves nothing of it was read.
 */
const declaredOnly = (url: string, length: number) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const { hostname, port, pathname } = new URL(url);
        let received = Buffer.alloc(0);
        const socket = connect(Number(port), hostname, () => {
          socket.write(
            [
              `POST ${pathname} HTTP/1.1`,
              `Host: ${hostname}:${port}`,
              "Content-Type: text/plain",
              `Content-Length: ${length}`,
              "",
              "",
            ].join("\r\n"),
          );
        });
        /** The answer, once all of it is here: by its length, or chunked. */
        const answer = () => {
          const end = received.indexOf("\r\n\r\n");
          if (end === -1) return undefined;
          const head = received.subarray(0, end).toString("latin1");
          const rest = received.subarray(end + 4);
          const status = Number(head.split(" ")[1]);
          const declared = /^content-length:\s*(\d+)$/im.exec(head);
          if (declared !== null) {
            const size = Number(declared[1]);
            return rest.length < size
              ? undefined
              : { status, text: rest.subarray(0, size).toString("utf8") };
          }
          if (!/^transfer-encoding:\s*chunked$/im.test(head)) return undefined;
          const chunks: Array<Buffer> = [];
          let at = 0;
          while (true) {
            const line = rest.indexOf("\r\n", at);
            if (line === -1) return undefined;
            const size = parseInt(rest.subarray(at, line).toString(), 16);
            if (size === 0) {
              return { status, text: Buffer.concat(chunks).toString("utf8") };
            }
            if (rest.length < line + 2 + size + 2) return undefined;
            chunks.push(rest.subarray(line + 2, line + 2 + size));
            at = line + 2 + size + 2;
          }
        };
        socket.on("data", (chunk: Buffer) => {
          received = Buffer.concat([received, chunk]);
          const done = answer();
          if (done !== undefined) {
            socket.destroy();
            resolve(done);
          }
        });
        socket.on("error", reject);
        socket.on("close", () =>
          reject(
            new Error(
              `closed before a whole answer: ${received.toString("latin1")}`,
            ),
          ),
        );
      }),
  );

test(
  "a sender may use GET, HEAD, PUT, PATCH, DELETE and OPTIONS as well as POST, and any other method is refused with 405",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/requests`,
    );
    const at = (path: string) => `${ingestUrl}/in/${environmentId}${path}`;

    const methods = ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"];
    for (const method of methods) {
      // A HEAD answer has no body to say which request it stored.
      expect(
        (yield* raw(at(`/${method.toLowerCase()}`), { method })).status,
      ).toBe(200);
    }
    const listed = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    expect(
      listed.items
        .map(({ method, path }) => ({ method: String(method), path }))
        .reverse(),
    ).toEqual(
      methods.map((method) => ({ method, path: `/${method.toLowerCase()}` })),
    );

    const refused = yield* raw(at("/propfind"), { method: "PROPFIND" });
    expect(refused).toEqual({
      status: 405,
      text: '{"error":"Method PROPFIND is not accepted"}',
    });
    const after = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    expect(after.items).toHaveLength(methods.length);
  }),
  timeout,
);

test(
  "a body of exactly 5 MiB is stored whole, and one byte more is refused with 413 and stores nothing",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/requests`,
    );
    const at = (path: string) => `${ingestUrl}/in/${environmentId}${path}`;
    const limit = 5 * 1024 * 1024;
    const atLimit = new Uint8Array(limit);
    for (let i = 0; i < limit; i++) atLimit[i] = i % 251;

    const kept = yield* raw(at("/large"), {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: atLimit,
    });
    expect(kept.status).toBe(200);
    const { id } = JSON.parse(kept.text) as { id: string };
    const stored = yield* api.requests.get({
      params: { environmentId, requestId: RequestId.make(id) },
    });
    expect(stored.body).toEqual(atLimit);

    // Refused by its declared length, before it is read, and by its real
    // size when no length is declared.
    const refusal = {
      status: 413,
      text: `{"error":"Body exceeds ${limit} bytes"}`,
    };
    const tooLarge = new Uint8Array(limit + 1).fill(0x61);
    const declared = yield* declaredOnly(at("/too-large-declared"), limit + 1);
    const chunked = yield* raw(at("/too-large-chunked"), {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(tooLarge);
          controller.close();
        },
      }),
    });
    expect(declared).toEqual(refusal);
    expect(chunked).toEqual(refusal);

    const page = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    expect(page.items.map((item) => String(item.id))).toEqual([id]);
  }),
  timeout,
);

test(
  "the web Worker's bundle renders the site with its head, and serves the dashboard and the docs' files",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    yield* Test.getWhenReady(`${webUrl}/`);

    const site = yield* HttpClient.get(`${webUrl}/`);
    const home = yield* site.text;
    // The docs are compiled at build time and bundled into the Worker.
    const docsPage = yield* HttpClient.get(`${webUrl}/docs/deliveries`);
    const docs = yield* docsPage.text;
    const page = yield* HttpClient.get(`${webUrl}/app/env/local/requests`);
    const html = yield* page.text;
    const script = yield* HttpClient.get(`${webUrl}/assets/main.js`);
    const styles = yield* HttpClient.get(`${webUrl}/assets/main.css`);
    const docsScript = yield* HttpClient.get(`${webUrl}/assets/docs.js`);
    const searchIndex = yield* HttpClient.get(
      `${webUrl}/assets/docs-search.json`,
    );
    const missing = yield* HttpClient.get(`${webUrl}/assets/nope.js`);
    // For crawlers: the icon a static file, robots.txt and the sitemap,
    // whose addresses are on the web Worker's own, as the stack binds it.
    const favicon = yield* HttpClient.get(`${webUrl}/favicon.ico`);
    const iconBytes = new Uint8Array(yield* favicon.arrayBuffer);
    const robots = yield* HttpClient.get(`${webUrl}/robots.txt`);
    const robotsText = yield* robots.text;
    const sitemap = yield* HttpClient.get(`${webUrl}/sitemap.xml`);
    const sitemapText = yield* sitemap.text;
    // No stack under test has a PostHog token: analytics' path is any
    // unknown one, and the script carries nothing of PostHog.
    const post = (path: string) =>
      HttpClient.execute(
        HttpClientRequest.post(`${webUrl}${path}`).pipe(
          HttpClientRequest.bodyText("{}", "text/plain"),
        ),
      );
    const analytics = yield* post(`${Analytics.path}/e/`);
    const unknown = yield* post("/nowhere/e/");
    const scriptText = yield* script.text;

    // The head is what a bundle that dropped Effect UI's head support
    // would be missing (`build.pure` in `WebWorker.ts`).
    expect(site.status).toBe(200);
    expect(home).toContain('<html lang="en"');
    expect(home).toMatch(
      /<title[^>]*>Durablehooks · Webhook infrastructure you can count on<\/title>/,
    );
    expect(home).toContain('href="/docs/local-development"');
    expect(home).toContain(
      'href="/docs/local-development#with-a-coding-agent"',
    );
    expect(home).toContain('<meta name="description"');
    expect(docsPage.status).toBe(200);
    expect(docs).toMatch(/<title[^>]*>Deliveries · Durablehooks docs<\/title>/);
    // The dashboard's one document, under a policy built without the
    // devtools, as every stack but `bun run dev` is.
    expect(page.status).toBe(200);
    expect(html).toContain('<div id="app">');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('id="dashboard-state"');
    expect(page.headers["content-security-policy"]).not.toContain("127.0.0.1");
    // What the build put in `dist/`, served as static assets.
    expect(script.headers["content-type"]).toContain("javascript");
    expect(styles.headers["content-type"]).toContain("text/css");
    expect(docsScript.headers["content-type"]).toContain("javascript");
    expect(searchIndex.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(favicon.status).toBe(200);
    expect(favicon.headers["content-type"]).toContain("image/");
    expect(favicon.headers["cache-control"]).toBe("public, max-age=604800");
    expect(Array.from(iconBytes.subarray(0, 4))).toEqual([0, 0, 1, 0]);
    expect(robots.status).toBe(200);
    expect(robotsText).toContain("Disallow: /app/\n");
    expect(robotsText).toContain(`Sitemap: ${webUrl}/sitemap.xml\n`);
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers["content-type"]).toBe(
      "application/xml; charset=utf-8",
    );
    expect(sitemapText).toContain(`<loc>${webUrl}/docs/deliveries</loc>`);
    expect(analytics.status).toBe(unknown.status);
    expect(scriptText.toLowerCase()).not.toContain("posthog");
  }),
  timeout,
);

test(
  "the web origin passes the API on to the API Worker",
  Effect.gen(function* () {
    const { webUrl, ingestUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    // The client the dashboard uses, pointed where the dashboard is served.
    const api = yield* Stack.client(webUrl);
    yield* Test.getWhenReady(`${webUrl}/v1/whoami`);

    const who = yield* api.session.whoami();
    const addresses = yield* api.addresses.get();
    const accepted = yield* Stack.post(ingestUrl, environmentId, "/stripe");
    const listed = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });

    expect(who._tag).toBe("Anyone");
    // Where ingest is, the API says, on this origin as on its own.
    expect(addresses.ingest).toBe(ingestUrl);
    expect(listed.items.map((item) => item.id)).toEqual([accepted.id]);
  }),
  timeout,
);

test(
  "a temporary inbox is write-only to the provider, private to its creator and bounded under concurrent posts",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const endpoint = apiUrl + Guest.path;
    yield* Test.getWhenReady(apiUrl + "/v1/addresses");
    const create = HttpClientRequest.post(endpoint);
    expect((yield* HttpClient.execute(create)).status).toBe(403);
    const created = yield* HttpClient.execute(
      create.pipe(
        HttpClientRequest.setHeader("x-durablehooks-inbox", "create"),
      ),
    );
    expect(created.status).toBe(201);
    expect(created.headers["cache-control"]).toContain("no-store");
    const { url, reader } = yield* Schema.decodeUnknownEffect(Guest.Created)(
      yield* created.json,
    );
    expect(url.startsWith(ingestUrl + "/try/")).toBe(true);
    expect(url.includes(reader)).toBe(false);
    const read = (token: string) =>
      HttpClient.execute(
        HttpClientRequest.get(endpoint).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      );
    expect((yield* read(url.slice(-43))).status).toBe(404);
    expect((yield* HttpClient.get(url)).status).toBe(405);
    const post = (body: string) =>
      HttpClient.execute(
        HttpClientRequest.post(url + "?secret=never").pipe(
          HttpClientRequest.setHeader("authorization", "Bearer never"),
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      );
    expect((yield* post("x".repeat(Guest.maxBytes + 1))).status).toBe(413);
    const codes = yield* Effect.forEach(
      Array.from({ length: Guest.maxRequests + 1 }, (_, i) => String(i)),
      (i) => Effect.map(post(i), (r) => r.status),
      { concurrency: 6 },
    );
    expect(codes.filter((code) => code === 200)).toHaveLength(
      Guest.maxRequests,
    );
    expect(codes.filter((code) => code === 429)).toHaveLength(1);
    const answer = yield* read(reader);
    expect(answer.status).toBe(200);
    expect(answer.headers["cache-control"]).toContain("no-store");
    const raw = yield* answer.json;
    expect(JSON.stringify(raw).includes("never")).toBe(false);
    const inbox = yield* Schema.decodeUnknownEffect(Guest.Inbox)(raw);
    expect(new Set(inbox.requests.map((r) => r.body)).size).toBe(
      Guest.maxRequests,
    );
  }),
  timeout,
);

test(
  "a private sandbox signs, holds, fans out, replays only billing and publishes",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(apiUrl + "/v1/addresses");
    const created = yield* HttpClient.execute(
      HttpClientRequest.post(apiUrl + Guest.path).pipe(
        HttpClientRequest.setHeader("x-durablehooks-inbox", "create"),
      ),
    );
    const { reader, url } = yield* Schema.decodeUnknownEffect(Guest.Created)(
      yield* created.json,
    );
    const call = (action: string, revision: number, key: string = reader) =>
      HttpClient.execute(
        HttpClientRequest.post(apiUrl + Trial.path).pipe(
          HttpClientRequest.bearerToken(key),
          HttpClientRequest.setHeaders({
            "x-sandbox-action": action,
            "x-sandbox-revision": String(revision),
          }),
        ),
      );
    expect((yield* call("receive", 0, url.slice(-43))).status).toBe(404);
    expect((yield* call("external", 0)).status).toBe(400);
    const act = Effect.fnUntraced(function* (
      action: Trial.Action,
      revision: number,
    ) {
      const response = yield* call(action, revision);
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toContain("no-store");
      return yield* Schema.decodeUnknownEffect(Trial.State)(
        yield* response.json,
      );
    });
    const first = yield* act("receive", 0);
    expect(first.verified).toBe(1);
    expect(first.attempts.map((a) => a.status).sort()).toEqual([204, 503]);
    expect((yield* call("receive", 0)).status).toBe(409);
    expect(Trial.next(first)).toBe("replay");
    expect((yield* act("replay", 1)).grants).toBe(1);
    const repeated = yield* act("replay", 2);
    expect(repeated.attempts.at(-1)?.outcome).toBe("Duplicate ignored");
    expect(repeated.attempts.filter((a) => a.app === "Analytics")).toHaveLength(
      1,
    );
    const held = yield* act("tamper", 3);
    expect(held.held).toBe(1);
    expect(held.attempts).toEqual(repeated.attempts);
    expect((yield* act("send", 4)).attempts.at(-1)?.app).toBe("Subscriber");
    yield* act("unprotect", 5);
    expect((yield* act("replay", 6)).grants).toBe(2);
    const reset = yield* act("reset", 7);
    expect(reset.attempts).toEqual([]);
    expect(reset.receive).toBe(2);
    expect(reset.send).toBe(4);
    const competing = yield* Effect.all(
      [call("send", reset.revision), call("receive", reset.revision)],
      { concurrency: 2 },
    );
    expect(competing.map((r) => r.status).sort()).toEqual([200, 409]);
  }),
  timeout,
);
