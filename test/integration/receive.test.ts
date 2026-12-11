/**
 * The whole stack, run locally the way `bun run dev` runs it: the Workers
 * in workerd, the environment object on local SQLite. A webhook goes in
 * through the ingest Worker and is read back through the API, with the
 * client the CLI uses: every method a sender may use, a body at the limit
 * and one byte over it, and a list read a page at a time. The web Worker
 * is checked where only its bundle,
 * as deployed, can be: what it renders and what it passes on. No
 * Cloudflare account is touched.
 */
import { expect } from "bun:test";
import { connect } from "node:net";
import * as Test from "@alchemy.run/test/Bun";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import * as Analytics from "@durablehooks/web/Analytics";
import { Effect } from "effect";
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
  "a request's event type is read at receive, and a list reads the columns it is asked for",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    const json = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value));

    const sent = [
      yield* Stack.post(ingestUrl, environmentId, "/stripe", {
        headers: {},
        body: json({
          type: "invoice.paid",
          data: { object: { amount: 1200, currency: "usd" } },
        }),
      }),
      yield* Stack.post(ingestUrl, environmentId, "/github", {
        headers: { "x-github-event": "push" },
        body: json({ ref: "refs/heads/main" }),
      }),
      yield* Stack.post(ingestUrl, environmentId, "/plain", {
        headers: {},
        body: new TextEncoder().encode("type=nothing"),
        contentType: "text/plain",
      }),
    ];
    // Each answered as accepted (`Stack.post` decodes the answer).
    expect(sent).toHaveLength(3);

    const page = yield* api.requests.list({
      params: { environmentId },
      query: { fields: "data.object.amount,data.object.currency" },
    });
    expect(
      page.items.map((item) => [item.path, item.eventType, item.fields]),
    ).toEqual([
      [
        "/plain",
        null,
        { "data.object.amount": null, "data.object.currency": null },
      ],
      [
        "/github",
        "push",
        { "data.object.amount": null, "data.object.currency": null },
      ],
      [
        "/stripe",
        "invoice.paid",
        { "data.object.amount": "1200", "data.object.currency": '"usd"' },
      ],
    ]);
    const [, , stripe] = page.items;
    if (stripe === undefined) throw new Error("unreachable");
    const stored = yield* api.requests.get({
      params: { environmentId, requestId: stripe.id },
    });
    expect(stored.eventType).toBe("invoice.paid");

    // A path it cannot read is refused, and says why.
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
  }),
  timeout,
);

test(
  "a list is searched by a field of the body, by text and by a header, every term at once",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    const json = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value));

    yield* Stack.post(ingestUrl, environmentId, "/stripe", {
      headers: {},
      body: json({
        type: "invoice.paid",
        data: { object: { amount: 1200, customer: "Acme Inc" } },
      }),
    });
    yield* Stack.post(ingestUrl, environmentId, "/github", {
      headers: { "x-github-event": "push" },
      body: json({ ref: "refs/heads/main" }),
    });
    yield* Stack.post(ingestUrl, environmentId, "/plain", {
      headers: {},
      body: new TextEncoder().encode("Card DECLINED for acme"),
      contentType: "text/plain",
    });
    const paths = (q: string) =>
      api.requests
        .list({ params: { environmentId }, query: { q, fields: "type" } })
        .pipe(Effect.map((page) => page.items.map((item) => item.path)));

    expect(yield* paths("type:invoice.paid")).toEqual(["/stripe"]);
    expect(yield* paths("data.object.amount:1200")).toEqual(["/stripe"]);
    expect(yield* paths('data.object.customer:"Acme Inc"')).toEqual([
      "/stripe",
    ]);
    expect(yield* paths("acme")).toEqual(["/plain", "/stripe"]);
    expect(yield* paths('"card declined"')).toEqual(["/plain"]);
    expect(yield* paths("header.X-GitHub-Event:PUSH")).toEqual(["/github"]);
    expect(yield* paths("acme type:invoice.paid")).toEqual(["/stripe"]);
    // With the other filters, and the columns, and how far it searched.
    const page = yield* api.requests.list({
      params: { environmentId },
      query: { q: "acme", source: "stripe", fields: "type" },
    });
    expect(page.items.map((item) => item.fields)).toEqual([
      { type: '"invoice.paid"' },
    ]);
    expect(page.searched).toEqual({ rows: 1, until: null });
    expect(page.next).toBeNull();
    // Without a search, nothing says how far one went.
    const plain = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    expect(plain.searched).toBeUndefined();

    // A search it cannot read is refused, and names the term.
    const refused = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/requests?q=${encodeURIComponent("acme a..b:1")}`,
    );
    expect(refused.status).toBe(400);
    expect(yield* refused.json).toMatchObject({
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
  "a list pages newest first: each page's next is where the following one begins, and the last has none",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    const sent: Array<string> = [];
    for (let i = 0; i < 5; i++) {
      sent.push(
        (yield* Stack.post(ingestUrl, environmentId, `/paged/${i}`)).id,
      );
    }
    const newestFirst = [...sent].reverse();

    const first = yield* api.requests.list({
      params: { environmentId },
      query: { limit: 2 },
    });
    const second = yield* api.requests.list({
      params: { environmentId },
      query: { limit: 2, before: first.next ?? undefined },
    });
    const last = yield* api.requests.list({
      params: { environmentId },
      query: { limit: 2, before: second.next ?? undefined },
    });

    expect(first.items.map((item) => String(item.id))).toEqual(
      newestFirst.slice(0, 2),
    );
    expect(String(first.next)).toBe(String(newestFirst[1]));
    expect(second.items.map((item) => String(item.id))).toEqual(
      newestFirst.slice(2, 4),
    );
    expect(last.items.map((item) => String(item.id))).toEqual(
      newestFirst.slice(4),
    );
    expect(last.next).toBeNull();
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
    expect(home).toMatch(/<title[^>]*>Durablehooks: receive and deliver/);
    expect(home).toContain('<meta name="description"');
    expect(docsPage.status).toBe(200);
    expect(docs).toMatch(/<title[^>]*>Deliveries · Durablehooks docs<\/title>/);
    // The dashboard's one document, under a policy built without the
    // devtools, as every stack but `bun run dev` is.
    expect(page.status).toBe(200);
    expect(html).toContain('<div id="app"></div>');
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
