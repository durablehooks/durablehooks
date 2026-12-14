/** The local runtime runs crons only on demand. Exercise both producers
 * through the queue to Usage without contacting the external capture API. */
import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as StageFiles from "../support/StageFiles.ts";
import * as Stack from "./Stack.ts";

const email = "owner@analytics.example.test";
const { test, stack } = Stack.make({ signUp: [email] });
const ledger = <A>(read: (db: Database) => A) =>
  Effect.sync(() => {
    const { databases } = StageFiles.remember(
      Test.defaultStage(),
      StageFiles.noNames(),
    );
    for (const id of databases) {
      const kind = "cloudflare-runtime-D1DatabaseObject";
      const file = join(
        StageFiles.alchemy,
        "local",
        "d1",
        kind,
        StageFiles.durableObjectFile(kind, id) + ".sqlite",
      );
      if (!existsSync(file)) continue;
      const db = new Database(file, { readonly: true });
      try {
        if (
          db
            .query("SELECT 1 FROM sqlite_master WHERE name='product_counts'")
            .get()
        )
          return read(db);
      } finally {
        db.close();
      }
    }
    throw new Error("Usage database missing");
  });

const labels = ledger((db) =>
  db
    .query<{ label: string }, []>(
      "SELECT label FROM product_counts ORDER BY label",
    )
    .all()
    .map((r) => r.label),
);

// Start with an empty ledger and directory. The cron should checkpoint a
// closed hour without making a network call or needing a browser session.
test(
  "the admin schedule closes an empty hour",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const query = new URLSearchParams({ cron: "*/5 * * * *" });
    const response = yield* HttpClient.get(
      adminUrl + "/cdn-cgi/handler/scheduled?" + query.toString(),
    );
    expect(response.status).toBe(200);
    const sent = ledger(
      (db) =>
        db
          .query<{ events: string }, []>(
            "SELECT events FROM product_exports WHERE sent=1",
          )
          .get()?.events,
    );
    expect(
      yield* Stack.eventually(
        sent,
        (events) => events !== undefined,
        "closed product export",
      ),
    ).toBe("[]");
  }),
  Stack.timeout,
);

test(
  "only successful documents and connections contribute fixed queue labels",
  Effect.gen(function* () {
    const { webUrl, apiUrl } = yield* stack;
    yield* Test.getWhenReady(apiUrl + "/api/auth/ok");
    const signed = yield* HttpClient.execute(
      HttpClientRequest.post(apiUrl + "/api/auth/sign-up/email").pipe(
        HttpClientRequest.setHeader("origin", apiUrl),
        HttpClientRequest.bodyJsonUnsafe({
          name: "Owner",
          email,
          password: "correct horse battery staple",
        }),
      ),
    );
    const { token } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ token: Schema.String }),
    )(yield* signed.json);
    const owner = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(token),
      ),
    });
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Private" },
    });
    const env = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "Production" },
    });
    const connect = owner.routing.connect({
      params: { environmentId: env.id },
      payload: {
        target: {
          source: "stripe",
          destination: "app",
          url: "http://localhost:3000/private",
        },
        verify: "none",
      },
    });
    yield* connect;
    yield* connect;
    expect((yield* HttpClient.get(webUrl + "/missing")).status).toBe(404);
    expect(
      (yield* HttpClient.get(webUrl + "/pricing", {
        headers: { cookie: "dh-no-count=1" },
      })).status,
    ).toBe(200);
    expect(
      (yield* HttpClient.get(webUrl + "/pricing", {
        headers: { "sec-gpc": "1" },
      })).status,
    ).toBe(200);
    expect((yield* HttpClient.get(webUrl + "/docs?private=value")).status).toBe(
      200,
    );
    expect(
      yield* Stack.eventually(
        labels,
        (rows) =>
          rows.includes("connections created") &&
          rows.includes("page requests"),
        "product counts in Usage",
      ),
    ).toEqual(["connections created", "page requests"]);
  }),
  Stack.timeout,
);
