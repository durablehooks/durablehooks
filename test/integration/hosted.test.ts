/**
 * The stack run the way it is deployed: sign-in on. An account is created,
 * then a workspace, an environment and an API key, and a webhook is sent to
 * the environment's slug. Everyone else is refused.
 *
 * `dh login` is run as a person runs it, as a separate process, while the
 * test plays the browser over HTTP with a cookie jar of its own. Only the
 * hand-off is checked here: the session it is given is stored, and a plain
 * command acts with it. What `dh` does with a session after that (`--local`,
 * `dh use`, `dh logout`, a denied code) is what a person sees, so the
 * end-to-end journeys check it (`e2e/journeys/hosted/context.test.ts`,
 * `sign-in-page.e2e.ts`). What the sign-in system does with a code is
 * here: it is approved once, it is the CLI's alone (another client id can
 * neither ask for one nor redeem one, RFC 8628 `invalid_client`), and one
 * it never issued is refused.
 *
 * A person's own local environment is made the first time they ask for it,
 * once however often and however fast they ask, and is theirs alone to
 * make: not a key's, not a stranger's, not anyone's with no credentials.
 *
 * A person's saved views are theirs alone: a teammate in the same
 * workspace sees none of them and reaches none by its identifier, a
 * stranger and a key are refused.
 *
 * It still runs in local simulators, and no Cloudflare account is touched.
 */
import { Database } from "bun:sqlite";
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { type Down, Outcome, Take, UpFrame } from "@durablehooks/api/Relay";
import * as Guest from "@durablehooks/api/GuestInbox";
import { principalHeader } from "@durablehooks/environment/PrincipalHeader";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  DestinationName,
  SourceName,
  Recipient,
} from "@durablehooks/routing/domain/Names";
import {
  RoutingDefinition,
  Subscription,
} from "@durablehooks/routing/domain/RoutingDefinition";
import { InvitationId } from "@durablehooks/tenancy/domain/Invitation";
import { local as localEnvironment } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Effect, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Cookies, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as StageFiles from "../support/StageFiles.ts";
import * as RelaySocket from "./RelaySocket.ts";
import * as Stack from "./Stack.ts";

// Sign-in on (the `hosted` lane, `Lanes.ts`), whose sign-up list names
// these three as a person might write them, in any case. The newcomer
// signs in with `dh login` to an account that is in no workspace yet,
// whatever the other tests have given the owner. The teammate is put in a
// workspace of the owner's, to see none of the owner's saved views. The
// control plane is built as it is deployed, with operators; nobody here
// signs in to it: `admin.test.ts` does.
const { test, stack } = Stack.make({
  signUp: [
    "Owner@Example.com",
    "Newcomer@Example.com",
    "Teammate@Example.com",
    "closure@example.com",
  ],
});
const { timeout } = Stack;

const password = "correct horse battery staple";
const Token = Schema.Struct({ token: Schema.String });

/** Calls one of the sign-in system's own endpoints. */
const auth = (apiUrl: string, path: string, body: Record<string, string>) =>
  HttpClient.execute(
    HttpClientRequest.post(`${apiUrl}/api/auth${path}`).pipe(
      HttpClientRequest.setHeader("origin", apiUrl),
      HttpClientRequest.bodyJsonUnsafe(body),
    ),
  );

/** The API as someone holding this bearer token or key, or as nobody. */
const apiAs = (apiUrl: string, token?: string | Redacted.Redacted<string>) =>
  HttpApiClient.make(Api, {
    baseUrl: apiUrl,
    ...(token === undefined
      ? {}
      : {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(token),
          ),
        }),
  });

/** Signs the owner in, creating the account the first time. */
const ownerToken = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
  yield* auth(apiUrl, "/sign-up/email", {
    name: "Owner",
    email: "owner@example.com",
    password,
  });
  const signedIn = yield* auth(apiUrl, "/sign-in/email", {
    email: "owner@example.com",
    password,
  });
  expect(signedIn.status).toBe(200);
  const { token } = yield* Schema.decodeUnknownEffect(Token)(
    yield* signedIn.json,
  );
  return token;
});

test(
  "sign-up is closed to addresses that are not on the allowlist",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);

    const refused = yield* auth(apiUrl, "/sign-up/email", {
      name: "Stranger",
      email: "stranger@example.com",
      password,
    });
    const signIn = yield* auth(apiUrl, "/sign-in/email", {
      email: "stranger@example.com",
      password,
    });

    expect(refused.status).toBe(403);
    expect(signIn.status).toBe(401);
  }),
  timeout,
);

test(
  "without credentials every endpoint answers 401",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    const nobody = yield* apiAs(apiUrl);

    const refusals = yield* Effect.all([
      nobody.session.whoami().pipe(Effect.flip),
      nobody.workspaces.list().pipe(Effect.flip),
      nobody.workspaces.places().pipe(Effect.flip),
      nobody.requests
        .list({ params: { environmentId: localEnvironment }, query: {} })
        .pipe(Effect.flip),
      (yield* apiAs(apiUrl, "dh_not-a-real-secret")).session
        .whoami()
        .pipe(Effect.flip),
    ]);

    expect(refusals.map((refusal) => refusal._tag)).toEqual([
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
    ]);
  }),
  timeout,
);

test(
  "how to sign in is read with no credential: this stack sends no mail, and offers passkeys on localhost",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);

    const methods = yield* (yield* apiAs(apiUrl)).signIn.methods();

    // Served on `localhost`, so passkeys are bound to it (`RelyingParty`).
    expect({ ...methods }).toEqual({
      mail: false,
      passkeys: true,
    });
  }),
  timeout,
);

test(
  "with no mail there are no invitations, by the API or by the sign-in system's own paths",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    const client = yield* HttpClient.HttpClient;
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Invites nobody" },
    });
    const tagOf = <A, E extends { readonly _tag: string }>(
      call: Effect.Effect<A, E>,
    ) =>
      call.pipe(
        Effect.map(() => "ok"),
        Effect.catch((error) => Effect.succeed(error._tag)),
      );
    const invitationId = InvitationId.make("AnyInvitationAtAll");

    const answers = yield* Effect.all([
      tagOf(
        owner.invitations.invite({
          params: { workspaceId: workspace.id },
          payload: { email: "someone@example.com", role: "member" },
        }),
      ),
      tagOf(
        owner.invitations.pending({ params: { workspaceId: workspace.id } }),
      ),
      tagOf(owner.invitations.read({ params: { invitationId } })),
      tagOf(owner.invitations.accept({ params: { invitationId } })),
    ]);
    const sideDoor = yield* client.execute(
      HttpClientRequest.post(
        `${apiUrl}/api/auth/organization/invite-member`,
      ).pipe(
        HttpClientRequest.setHeaders({
          origin: apiUrl,
          authorization: `Bearer ${token}`,
        }),
        HttpClientRequest.bodyJsonUnsafe({
          email: "someone@example.com",
          role: "member",
          organizationId: workspace.id,
        }),
      ),
    );
    const listDoor = yield* client.execute(
      HttpClientRequest.get(
        `${apiUrl}/api/auth/organization/list-invitations?organizationId=${workspace.id}`,
      ).pipe(HttpClientRequest.bearerToken(token)),
    );

    expect(answers).toEqual(["MailOff", "MailOff", "MailOff", "MailOff"]);
    expect(sideDoor.status).toBe(404);
    expect(listDoor.status).toBe(404);
  }),
  timeout,
);

test(
  "an owner makes an environment, and webhooks reach it by its slug alone",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const client = yield* HttpClient.HttpClient;

    const workspace = yield* owner.workspaces.create({
      payload: { name: "Acme" },
    });
    const environment = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });

    const bySlug = yield* client.post(
      `${ingestUrl}/in/${environment.slug}/stripe`,
    );
    const byIdentifier = yield* client.post(
      `${ingestUrl}/in/${environment.id}/stripe`,
    );
    const byGuess = yield* client.post(`${ingestUrl}/in/aaaaaaaaaaaa/stripe`);
    const byLocal = yield* client.post(`${ingestUrl}/in/local/stripe`);
    const page = yield* owner.requests.list({
      params: { environmentId: environment.id },
      query: {},
    });

    expect((yield* owner.workspaces.list()).map((w) => w.id)).toContain(
      workspace.id,
    );
    expect(
      yield* owner.environments.list({ params: { workspaceId: workspace.id } }),
    ).toEqual([environment]);
    expect(yield* owner.workspaces.places()).toContainEqual({
      workspace,
      environments: [environment],
    });
    expect([
      bySlug.status,
      byIdentifier.status,
      byGuess.status,
      byLocal.status,
    ]).toEqual([200, 404, 404, 404]);
    expect(page.items.map((item) => item.path)).toEqual(["/stripe"]);
  }),
  timeout,
);

test(
  "a person's local environment is made the first time they ask, once, and is an ordinary environment",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const client = yield* HttpClient.HttpClient;
    const who = yield* owner.session.whoami();
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Local" },
    });
    const production = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const ask = owner.environments.local({
      params: { workspaceId: workspace.id },
    });

    // Asked twice at once, as two tabs or a double click would, and again.
    const [one, two] = yield* Effect.all([ask, ask], { concurrency: 2 });
    const again = yield* ask;
    const listed = yield* owner.environments.list({
      params: { workspaceId: workspace.id },
    });

    expect(who).toMatchObject({ _tag: "SignedInUser", userId: one.localTo });
    expect(one.name).toBe("local");
    expect(two).toEqual(one);
    expect(again).toEqual(one);
    expect(production.localTo).toBeNull();
    expect(listed.map((environment) => environment.id)).toEqual([
      production.id,
      one.id,
    ]);
    expect(
      yield* owner.environments.get({ params: { environmentId: one.id } }),
    ).toEqual(one);

    // Ordinary in every other way: its address, its keys, its routing.
    const sent = yield* client.post(`${ingestUrl}/in/${one.slug}/stripe`);
    expect(sent.status).toBe(200);
    const key = yield* owner.keys.issue({
      params: { environmentId: one.id },
      payload: { name: "laptop" },
    });
    const asKey = yield* apiAs(apiUrl, key.secret);
    expect(
      (yield* asKey.requests.list({
        params: { environmentId: one.id },
        query: {},
      })).items.map((item) => item.path),
    ).toEqual(["/stripe"]);

    // A key belongs to an environment, not a person: it cannot make one.
    const byKey = yield* asKey.environments
      .local({ params: { workspaceId: workspace.id } })
      .pipe(Effect.flip);
    const byNobody = yield* (yield* apiAs(apiUrl)).environments
      .local({ params: { workspaceId: workspace.id } })
      .pipe(Effect.flip);
    expect(byKey._tag).toBe("Forbidden");
    expect(byNobody._tag).toBe("Unauthorized");
  }),
  timeout,
);

test(
  "nobody makes a local environment in a workspace they are not in",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Not theirs" },
    });
    const page = yield* newcomerBrowser;
    const theirs = yield* page.post(
      `/v1/workspaces/${workspace.id}/environments/local`,
      {},
    );

    expect(theirs.status).toBe(403);
    expect(
      yield* owner.environments.list({ params: { workspaceId: workspace.id } }),
    ).toEqual([]);
  }),
  timeout,
);

test(
  "an API key works in its own environment, nowhere else, and not once revoked",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Keys" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }

    const issued = yield* owner.keys.issue({
      params: { environmentId: mine.id },
      payload: { name: "ci" },
    });
    const program = yield* apiAs(apiUrl, issued.secret);

    const who = yield* program.session.whoami();
    const own = yield* program.requests.list({
      params: { environmentId: mine.id },
      query: {},
    });
    const event = {
      recipient: Recipient.make("acme"),
      id: "inv_42",
      type: "invoice.paid",
      data: {},
    };
    const publish = (environmentId: typeof mine.id) =>
      program.requests.publish({ params: { environmentId }, payload: event });
    expect((yield* publish(other.id).pipe(Effect.flip))._tag).toBe("Forbidden");
    const subscribe = (environmentId: typeof mine.id, url: string) =>
      program.routing.subscribe({
        params: { environmentId },
        payload: Schema.decodeUnknownSync(Subscription)({
          recipient: "acme",
          endpoint: "main",
          url,
          events: ["invoice.refunded"],
        }),
      });
    expect(
      (yield* subscribe(other.id, "https://example.com/events").pipe(
        Effect.flip,
      ))._tag,
    ).toBe("Forbidden");
    expect(
      (yield* subscribe(mine.id, "https://example.com/events")).destination,
    ).toBe(DestinationName.make("acme.main"));
    const published = yield* publish(mine.id);
    expect(published.deliveries).toEqual([]);
    expect((yield* publish(mine.id)).duplicate).toBe(true);
    expect((yield* program.workspaces.places().pipe(Effect.flip))._tag).toBe(
      "Forbidden",
    );
    const record = yield* program.environments.get({
      params: { environmentId: mine.id },
    });
    const elsewhere = yield* program.requests
      .list({ params: { environmentId: other.id }, query: {} })
      .pipe(Effect.flip);
    const managing = yield* program.keys
      .list({ params: { environmentId: mine.id } })
      .pipe(Effect.flip);

    yield* owner.keys.revoke({
      params: { environmentId: mine.id, keyId: issued.key.id },
    });
    expect((yield* publish(mine.id).pipe(Effect.flip))._tag).toBe(
      "Unauthorized",
    );
    const afterRevoke = yield* program.session.whoami().pipe(Effect.flip);

    expect(who).toMatchObject({ _tag: "KeyHolder", environmentId: mine.id });
    expect(own.items).toEqual([]);
    expect(record.slug).toBe(mine.slug);
    expect(elsewhere._tag).toBe("Forbidden");
    expect(managing._tag).toBe("Forbidden");
    expect(afterRevoke._tag).toBe("Unauthorized");
  }),
  timeout,
);

test(
  "an environment's secrets are reached by its workspace's people and its own keys, and nobody else",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Secrets" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    yield* owner.routing.apply({
      query: {},
      params: { environmentId: mine.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { app: { url: "http://localhost:3000/webhooks" } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });
    const [ownKey, otherKey] = yield* Effect.all(
      [mine, other].map((environment) =>
        owner.keys.issue({
          params: { environmentId: environment.id },
          payload: { name: "ci" },
        }),
      ),
    );
    if (ownKey === undefined || otherKey === undefined) {
      return yield* Effect.die(new Error("keys were not issued"));
    }

    // The newcomer, signed in, is in none of the owner's workspaces.
    yield* newcomerBrowser;
    const signedIn = yield* auth(apiUrl, "/sign-in/email", {
      email: "newcomer@example.com",
      password,
    });
    const { token: newcomerToken } = yield* Schema.decodeUnknownEffect(Token)(
      yield* signedIn.json,
    );

    /** How each secret endpoint, on `mine`, refuses `api`: its error's tag. */
    const everyEndpoint = (api: Effect.Success<ReturnType<typeof apiAs>>) => {
      const source = {
        environmentId: mine.id,
        source: SourceName.make("stripe"),
      };
      const destination = {
        environmentId: mine.id,
        destination: DestinationName.make("app"),
      };
      const tag = <A, E extends { readonly _tag: string }>(
        call: Effect.Effect<A, E>,
      ) => Effect.map(Effect.flip(call), (error) => error._tag);
      return Effect.all([
        tag(api.secrets.list({ params: { environmentId: mine.id } })),
        tag(
          api.secrets.setSource({
            params: source,
            payload: { secret: Redacted.make("whsec_not_theirs_to_set") },
          }),
        ),
        tag(api.secrets.removeSource({ params: source })),
        tag(api.secrets.revealDestination({ params: destination })),
        tag(api.secrets.rollDestination({ params: destination, payload: {} })),
      ]);
    };

    // This environment's own key may: it is how CI sets a secret.
    const program = yield* apiAs(apiUrl, ownKey.secret);
    const set = yield* program.secrets.setSource({
      params: { environmentId: mine.id, source: SourceName.make("stripe") },
      payload: { secret: Redacted.make("whsec_set_by_ci_7777") },
    });
    const revealed = yield* program.secrets.revealDestination({
      params: {
        environmentId: mine.id,
        destination: DestinationName.make("app"),
      },
    });
    expect(set).toMatchObject({ lastFour: "7777", setBy: ownKey.key.id });
    expect(revealed.setBy).toBe(ownKey.key.id);

    // Another environment's key, a person of another workspace, and
    // nobody, are refused on every one, and change nothing.
    const asOtherKey = yield* apiAs(apiUrl, otherKey.secret);
    const asNewcomer = yield* apiAs(apiUrl, newcomerToken);
    const asNobody = yield* apiAs(apiUrl);
    for (const [who, api, refusal] of [
      ["another environment's key", asOtherKey, "Forbidden"],
      ["a person of another workspace", asNewcomer, "Forbidden"],
      ["nobody", asNobody, "Unauthorized"],
    ] as const) {
      const refused = yield* everyEndpoint(api);
      expect([who, ...refused]).toEqual([
        who,
        refusal,
        refusal,
        refusal,
        refusal,
        refusal,
      ]);
    }

    const listed = yield* owner.secrets.list({
      params: { environmentId: mine.id },
    });
    expect(
      listed.map((summary) => [summary.kind, summary.name, summary.lastFour]),
    ).toEqual([
      ["source", "stripe", "7777"],
      ["destination", "app", revealed.lastFour],
    ]);
  }),
  timeout,
);

test(
  "a source is connected by its workspace's people and its environment's own key, and nobody else",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Connections" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    const [ownKey, otherKey] = yield* Effect.all(
      [mine, other].map((environment) =>
        owner.keys.issue({
          params: { environmentId: environment.id },
          payload: { name: "ci" },
        }),
      ),
    );
    if (ownKey === undefined || otherKey === undefined) {
      return yield* Effect.die(new Error("keys were not issued"));
    }
    yield* newcomerBrowser;
    const signedIn = yield* auth(apiUrl, "/sign-in/email", {
      email: "newcomer@example.com",
      password,
    });
    const { token: newcomerToken } = yield* Schema.decodeUnknownEffect(Token)(
      yield* signedIn.json,
    );
    const app = "http://localhost:3000/webhooks";

    // A member of the workspace connects, adding the destination.
    const byMember = yield* owner.routing.connect({
      params: { environmentId: mine.id },
      payload: {
        target: { source: "stripe", destination: "app", url: app },
        verify: "none",
      },
    });
    expect(byMember.version).toBe(1);

    // The environment's own key connects another source to it.
    const program = yield* apiAs(apiUrl, ownKey.secret);
    const byKey = yield* program.routing.connect({
      params: { environmentId: mine.id },
      payload: {
        target: { source: "github", destination: "app" },
        verify: "none",
      },
    });
    expect(byKey.version).toBe(2);

    // Another environment's key, a person of another workspace, and
    // nobody are refused as on any other call about this environment, and
    // change nothing.
    const tag = <A, E extends { readonly _tag: string }>(
      call: Effect.Effect<A, E>,
    ) => Effect.map(Effect.flip(call), (error) => error._tag);
    for (const [who, api, refusal] of [
      [
        "another environment's key",
        yield* apiAs(apiUrl, otherKey.secret),
        "Forbidden",
      ],
      [
        "a person of another workspace",
        yield* apiAs(apiUrl, newcomerToken),
        "Forbidden",
      ],
      ["nobody", yield* apiAs(apiUrl), "Unauthorized"],
    ] as const) {
      const connecting = yield* tag(
        api.routing.connect({
          params: { environmentId: mine.id },
          payload: {
            target: { source: "shopify", destination: "theirs", url: app },
            verify: "none",
          },
        }),
      );
      const reading = yield* tag(
        api.routing.get({ params: { environmentId: mine.id } }),
      );
      expect([who, connecting, reading]).toEqual([who, refusal, refusal]);
    }

    const routing = yield* owner.routing.get({
      params: { environmentId: mine.id },
    });
    expect(routing.version).toBe(2);
    expect(
      routing.definition.connections.map((each) => [
        String(each.source),
        String(each.destination),
      ]),
    ).toEqual([
      ["stripe", "app"],
      ["github", "app"],
    ]);
  }),
  timeout,
);

test(
  "a key connects a custom source with a signing preset: held until its secret is set, then only correctly signed webhooks reach the app",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Verified" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    const [ownKey, otherKey] = yield* Effect.all(
      [mine, other].map((environment) =>
        owner.keys.issue({
          params: { environmentId: environment.id },
          payload: { name: "ci" },
        }),
      ),
    );
    if (ownKey === undefined || otherKey === undefined) {
      return yield* Effect.die(new Error("keys were not issued"));
    }
    const arrived: Array<{ path: string; body: string }> = [];
    const app = Bun.serve({
      port: 0,
      fetch: async (request) => {
        arrived.push({
          path: new URL(request.url).pathname,
          body: await request.text(),
        });
        return new Response("ok");
      },
    });
    const url = `http://localhost:${app.port}/hooks`;
    const environmentId = mine.id;
    const program = yield* apiAs(apiUrl, ownKey.secret);
    const tag = <A, E extends { readonly _tag: string }>(
      call: Effect.Effect<A, E>,
    ) => Effect.map(Effect.flip(call), (error) => error._tag);
    const version = Effect.map(
      owner.routing.get({ params: { environmentId } }),
      (routing) => routing.version,
    );

    yield* Effect.gen(function* () {
      // Another environment's key is refused before anything changes.
      const refused = yield* tag(
        (yield* apiAs(apiUrl, otherKey.secret)).routing.connect({
          params: { environmentId },
          payload: {
            target: { source: "billing", destination: "app", url },
            verify: "stripe",
          },
        }),
      );
      expect(refused).toBe("Forbidden");
      expect(yield* version).toBe(0);

      // The 0.0.3 agent tool silently dropped unknown verification
      // fields. Such a request must fail without creating an open route.
      const oldTarget = { source: "billing", destination: "app", url };
      for (const body of [oldTarget, { target: oldTarget }]) {
        const response = yield* HttpClient.execute(
          HttpClientRequest.post(
            `${apiUrl}/v1/environments/${environmentId}/routing/connections`,
          ).pipe(
            HttpClientRequest.bearerToken(ownKey.secret),
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        );
        expect(response.status).toBe(400);
        if (body === oldTarget) {
          expect(yield* response.json).toMatchObject({
            _tag: "InvalidConnection",
            message: expect.stringContaining("Get started"),
          });
        }
      }
      expect(yield* version).toBe(0);

      // The environment's own key connects: the route and its preset are
      // one write. A preset no one has is refused, naming the presets.
      const unknown = yield* Effect.flip(
        program.routing.connect({
          params: { environmentId },
          payload: {
            target: { source: "billing", destination: "app", url },
            verify: "strip",
          },
        }),
      );
      expect(unknown).toMatchObject({
        _tag: "InvalidVerify",
        source: "billing",
      });
      expect(yield* version).toBe(0);
      const connected = yield* program.routing.connect({
        params: { environmentId },
        payload: {
          target: { source: "billing", destination: "app", url },
          verify: "stripe",
        },
      });
      expect(connected.version).toBe(1);
      expect(connected.definition.verifyOf(SourceName.make("billing"))).toBe(
        "stripe",
      );

      // A source routed without a check, or with another preset, is
      // never given or changed to one by connecting: both are refused, and
      // routing stays as it was.
      yield* program.routing.connect({
        params: { environmentId },
        payload: {
          target: { source: "open", destination: "app" },
          verify: "none",
        },
      });
      for (const [source, verify] of [
        ["open", "stripe"],
        ["billing", "github"],
      ] as const) {
        expect(
          yield* tag(
            program.routing.connect({
              params: { environmentId },
              payload: { target: { source, destination: "app" }, verify },
            }),
          ),
        ).toBe("SourceExists");
      }
      const routing = yield* owner.routing.get({ params: { environmentId } });
      expect(routing.version).toBe(2);
      expect(routing.definition.verifyOf(SourceName.make("open"))).toBe(
        undefined,
      );
      expect(routing.definition.verifyOf(SourceName.make("billing"))).toBe(
        "stripe",
      );

      const secret = "whsec_connected_by_ci_4242";
      const body = '{"id":"evt_1","type":"invoice.paid"}';
      const signed = (key: string, at: number) =>
        `t=${at},v1=${createHmac("sha256", key).update(`${at}.${body}`).digest("hex")}`;
      const now = Math.floor(
        DateTime.toEpochMillis(yield* DateTime.now) / 1000,
      );
      const send = (signature: string) =>
        HttpClient.execute(
          HttpClientRequest.post(`${ingestUrl}/in/${mine.slug}/billing`).pipe(
            HttpClientRequest.setHeader("stripe-signature", signature),
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        ).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.json, (answer) => ({
              status: response.status,
              answer: answer as {
                readonly id: string;
                readonly deliveries?: ReadonlyArray<string>;
              },
            })),
          ),
        );
      const read = (id: string) =>
        program.requests.get({
          params: { environmentId, requestId: RequestId.make(id) },
        });

      // Before the source has a secret, even a correctly signed webhook
      // is held, and nothing reaches the app.
      const early = yield* send(signed(secret, now));
      expect(early.status).toBe(401);
      expect(early.answer.deliveries).toBeUndefined();
      const held = yield* read(early.answer.id);
      expect(held.held).toBe(true);
      expect(held.verification).toMatchObject({
        status: "failed",
        reason: "NoSecret",
        scheme: "stripe",
      });

      // Set by the key, without the secret ever being answered back.
      const set = yield* program.secrets.setSource({
        params: { environmentId, source: SourceName.make("billing") },
        payload: { secret: Redacted.make(secret) },
      });
      expect(set.lastFour).toBe("4242");
      expect(JSON.stringify(set)).not.toContain(secret);

      // Now a correctly signed webhook is delivered to the app, and one
      // signed with another key is held.
      const good = yield* send(signed(secret, now));
      expect(good.status).toBe(200);
      const [deliveryId] = good.answer.deliveries ?? [];
      if (deliveryId === undefined) throw new Error("no delivery was created");
      const delivered = yield* Stack.settled(
        program,
        environmentId,
        DeliveryId.make(deliveryId),
      );
      expect(delivered.delivery.status).toBe("delivered");
      expect(arrived).toEqual([{ path: "/hooks", body }]);

      const forged = yield* send(signed("whsec_someone_else_0000", now));
      expect(forged.status).toBe(401);
      expect(forged.answer.deliveries).toBeUndefined();
      expect((yield* read(forged.answer.id)).verification).toMatchObject({
        status: "failed",
        reason: "NoMatch",
      });
      expect(arrived).toHaveLength(1);
    }).pipe(Effect.ensuring(Effect.promise(() => app.stop(true))));
  }),
  timeout,
);

/**
 * A stand-in for the local stack, with sign-in off, where `dh` is told the
 * local stack is: so nothing it does here reaches a stack someone is
 * running on this machine.
 */
let localStack: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  localStack = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/v1/whoami"
        ? Response.json({ _tag: "Anyone" })
        : new Response("not here", { status: 404 }),
  });
});

afterAllBun(() => localStack.stop(true));

/**
 * `dh`, bundled from its source before the tests, as the end-to-end layer
 * runs it (`e2e/run.ts`): the same code, started in a third of the time,
 * which a test that runs it several times spends inside its second
 * (`Budget.ts`).
 */
let cliMain = "";
let cliBundle = "";

beforeAllBun(async () => {
  cliBundle = await mkdtemp(join(tmpdir(), "durablehooks-dh-"));
  const built = await Bun.build({
    entrypoints: [
      new URL("../../apps/cli/src/main.ts", import.meta.url).pathname,
    ],
    target: "bun",
    outdir: cliBundle,
    naming: "dh.js",
  });
  if (!built.success) {
    throw new AggregateError(built.logs, "dh did not build");
  }
  cliMain = join(cliBundle, "dh.js");
});

afterAllBun(() => rm(cliBundle, { recursive: true, force: true }));

/**
 * The environment `dh` runs in: its own config directory, the local stack
 * where the stand-in is, a hosted service where nothing answers, and none
 * of the variables that would name an API, a key or an environment.
 */
const cliEnvironment = (configDir: string) => {
  const {
    DURABLEHOOKS_API_URL: _url,
    DURABLEHOOKS_API_KEY: _key,
    DURABLEHOOKS_ENVIRONMENT: _environment,
    ...inherited
  } = process.env;
  return {
    ...inherited,
    DURABLEHOOKS_CONFIG_DIR: configDir,
    DURABLEHOOKS_DEV_API_PORT: String(localStack.port),
    // Told nothing, dh goes to the hosted service: here, nowhere.
    DURABLEHOOKS_HOSTED_API_URL: "http://127.0.0.1:9",
  };
};

interface Finished {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Starts `dh`, and kills it when the scope closes, whether it finished or
 * the test failed waiting for it.
 */
const spawnDh = (configDir: string, args: ReadonlyArray<string>) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn([process.execPath, cliMain, ...args], {
        env: cliEnvironment(configDir),
        stdout: "pipe",
        stderr: "pipe",
      }),
    ),
    (child) => Effect.sync(() => child.kill()),
  );

/** Runs one `dh` command to the end. */
const dh = (configDir: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const child = yield* spawnDh(configDir, args);
    return yield* Effect.promise(async (): Promise<Finished> => {
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, stdout, stderr };
    });
  });

/**
 * Starts `dh login --no-browser` and reads the code it prints. `finished`
 * is the rest of its run. It is killed when the scope closes.
 */
const startLogin = (configDir: string, apiUrl: string) =>
  Effect.gen(function* () {
    const child = yield* spawnDh(configDir, [
      "--api-url",
      apiUrl,
      "login",
      "--no-browser",
    ]);
    return yield* Effect.promise(async () => {
      const reader = child.stderr.getReader();
      const decoder = new TextDecoder();
      let printed = "";
      let found: RegExpExecArray | null = null;
      while (found === null) {
        const { value, done } = await reader.read();
        if (done) {
          throw new Error(`dh login stopped before giving a code:\n${printed}`);
        }
        printed += decoder.decode(value);
        found = /\/device\?user_code=([A-Z0-9]+)/.exec(printed);
      }
      const userCode = found[1] ?? "";
      const finished = (async (): Promise<Finished> => {
        const readRest = async (): Promise<string> => {
          let rest = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) {
              return rest;
            }
            rest += decoder.decode(value);
          }
        };
        const [stdout, rest, code] = await Promise.all([
          new Response(child.stdout).text(),
          readRest(),
          child.exited,
        ]);
        return { code, stdout, stderr: printed + rest };
      })();
      return { printed, userCode, finished };
    });
  });

/** A browser: requests to the API's origin, with the cookies it was given. */
const browser = (apiUrl: string) => {
  const cookies = new Map<string, string>();
  const send = (path: string, init: RequestInit = {}) =>
    Effect.promise(async () => {
      const headers = new Headers(init.headers);
      headers.set(
        "cookie",
        [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
      );
      if (init.body !== undefined) {
        headers.set("content-type", "application/json");
        headers.set("origin", apiUrl);
      }
      const response = await fetch(`${apiUrl}${path}`, { ...init, headers });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair = ""] = cookie.split(";");
        const at = pair.indexOf("=");
        cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
      // A refusal may have no JSON body: it is then its text.
      const text = await response.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON: keep the text.
      }
      return { status: response.status, body };
    });
  return {
    get: (path: string) => send(path),
    post: (path: string, body: object) =>
      send(path, { method: "POST", body: JSON.stringify(body) }),
  };
};

// Only the isolated simulator database is changed. Each test restores the
// unapproved installation even if an assertion fails.
const approveClosure = Effect.acquireRelease(
  Effect.sync(() =>
    inControlDatabase(
      "insert into closure_readiness(protocol,verified_at) values ('closure-v1',CURRENT_TIMESTAMP)",
    ),
  ),
  () =>
    Effect.sync(() =>
      inControlDatabase(
        "delete from closure_readiness where protocol='closure-v1'",
      ),
    ),
);

const closeAsOwner = Effect.fn("closeAsOwner")(function* (
  webUrl: string,
  id: string,
) {
  yield* approveClosure;
  const page = browser(webUrl);
  expect(
    (yield* page.post("/api/auth/sign-in/email", {
      email: "owner@example.com",
      password,
    })).status,
  ).toBe(200);
  expect(
    (yield* page.post("/v1/workspaces/" + id + "/close", {
      account: false,
      confirmation: "DELETE WORKSPACE",
    })).status,
  ).toBe(200);
}, Effect.scoped);

/** Signs the newcomer in, in a browser, creating the account the first time. */
const newcomerBrowser = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
  const page = browser(apiUrl);
  yield* page.post("/api/auth/sign-up/email", {
    name: "Newcomer",
    email: "newcomer@example.com",
    password,
  });
  const signedIn = yield* page.post("/api/auth/sign-in/email", {
    email: "newcomer@example.com",
    password,
  });
  expect(signedIn.status).toBe(200);
  return page;
});

const Stored = Schema.fromJsonString(
  Schema.Struct({
    current: Schema.optionalKey(Schema.String),
    sessions: Schema.Record(
      Schema.String,
      Schema.Struct({
        token: Schema.String,
        email: Schema.String,
        environment: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

const storedIn = (configDir: string) =>
  Effect.promise(() =>
    readFile(join(configDir, "credentials.json"), "utf8"),
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Stored)));

/** `dh whoami --json`: the API's principal, and where commands go. */
const WhoAmI = Schema.fromJsonString(
  Schema.Struct({
    principal: Schema.Struct({ _tag: Schema.String }),
    apiUrl: Schema.String,
    environmentId: Schema.NullOr(Schema.String),
  }),
);
const whoami = Schema.decodeUnknownEffect(WhoAmI);

const temporaryConfig = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "durablehooks-cli-"))),
  (directory) =>
    Effect.promise(() => rm(directory, { recursive: true, force: true })),
);

test(
  "dh login signs in through the browser, and a plain command acts with the session it stored",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const configDir = yield* temporaryConfig;
    const page = yield* newcomerBrowser;

    // The CLI prints the page to open, with the code in it.
    const login = yield* startLogin(configDir, apiUrl);
    expect(login.printed).toContain(
      `${apiUrl}/device?user_code=${login.userCode}`,
    );
    const claimed = yield* page.get(
      `/api/auth/device?user_code=${login.userCode}`,
    );
    const approved = yield* page.post("/api/auth/device/approve", {
      userCode: login.userCode,
    });
    const loggedIn = yield* Effect.promise(() => login.finished);

    expect(claimed).toMatchObject({
      status: 200,
      body: { status: "pending", client_id: "durablehooks-cli" },
    });
    expect(approved.status).toBe(200);
    expect(loggedIn.code).toBe(0);
    expect(loggedIn.stdout).toContain(
      `Logged in to ${apiUrl} as newcomer@example.com`,
    );
    expect(loggedIn.stdout).toContain(
      "Created workspace Personal and environment production.",
    );

    // The session it was given is stored, and the API takes it: the
    // defaults were created on the server with it, and selected here.
    const stored = yield* storedIn(configDir);
    const session = stored.sessions[apiUrl];
    if (session === undefined) {
      return yield* Effect.die(new Error("no session was stored"));
    }
    const newcomer = yield* apiAs(apiUrl, session.token);
    const [personal, ...otherWorkspaces] = yield* newcomer.workspaces.list();
    if (personal === undefined) {
      return yield* Effect.die(new Error("no workspace was created"));
    }
    const created = yield* newcomer.environments.list({
      params: { workspaceId: personal.id },
    });
    const [production] = created;
    expect(personal.name).toBe("Personal");
    expect(otherWorkspaces).toEqual([]);
    expect(created.map((environment) => environment.name)).toEqual([
      "production",
    ]);
    expect(stored.current).toBe(apiUrl);
    expect(session.environment).toBe(production?.id);
    // The address to post to is whole: the API said where ingest is.
    expect(loggedIn.stdout).toContain(
      `${ingestUrl}/in/${production?.slug}/<source>`,
    );

    // A plain command, with no flags and no variables, acts there.
    const who = yield* dh(configDir, "whoami", "--json");
    const issued = yield* dh(configDir, "keys", "create", "ci", "--json");
    const keys = yield* newcomer.keys.list({
      params: { environmentId: production?.id ?? localEnvironment },
    });
    expect(yield* whoami(who.stdout)).toEqual({
      principal: { _tag: "SignedInUser" },
      apiUrl,
      environmentId: production?.id ?? null,
    });
    expect(issued.code).toBe(0);
    expect(JSON.parse(issued.stdout)).toMatchObject({
      key: { name: "ci", environmentId: production?.id },
    });
    expect(keys.map((key) => key.name)).toEqual(["ci"]);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "the address dh login gives sends a person on to the dashboard, code and all",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);

    // Not followed, to see where it points.
    const sent = yield* Effect.promise(() =>
      fetch(`${apiUrl}/device?user_code=ABCD-EFGH`, { redirect: "manual" }),
    );
    const page = yield* HttpClient.get(`${apiUrl}/device?user_code=ABCD-EFGH`);

    expect(sent.status).toBe(302);
    expect(sent.headers.get("location")).toBe(
      `${webUrl}/app/device?user_code=ABCD-EFGH`,
    );
    // Followed, it is the dashboard's document, which cannot be framed and
    // connects to nothing but its own origin.
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    const policy = (page.headers["content-security-policy"] ?? "")
      .split(";")
      .map((part) => part.trim());
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("form-action 'self'");
    const html = yield* page.text;
    expect(html).toContain('<div id="app">');
    expect(html).toContain('id="dashboard-state"');
    expect(html).not.toContain("ABCD-EFGH");
  }),
  timeout,
);

test(
  "a dh login code is approved once: approving it again is refused, and the login it made stands",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const configDir = yield* temporaryConfig;
    const page = yield* newcomerBrowser;

    const login = yield* startLogin(configDir, apiUrl);
    yield* page.get(`/api/auth/device?user_code=${login.userCode}`);
    const approved = yield* page.post("/api/auth/device/approve", {
      userCode: login.userCode,
    });
    const loggedIn = yield* Effect.promise(() => login.finished);
    expect(approved.status).toBe(200);
    expect(loggedIn.code).toBe(0);

    const again = yield* page.post("/api/auth/device/approve", {
      userCode: login.userCode,
    });
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(again.status).toBeLessThan(500);
    // Opened again, it is no longer waiting for anyone.
    const reopened = yield* page.get(
      `/api/auth/device?user_code=${login.userCode}`,
    );
    expect(JSON.stringify(reopened.body)).not.toContain('"status":"pending"');

    const who = yield* dh(configDir, "whoami");
    expect(who.code).toBe(0);
    expect(who.stdout).toContain("Logged in as newcomer@example.com");
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a device code is the CLI's alone: another client id can neither ask for one nor redeem one",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const page = yield* newcomerBrowser;
    const device = (path: string, json: unknown) =>
      Effect.promise(async () => {
        const response = await fetch(`${apiUrl}/api/auth/device/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(json),
        });
        return { status: response.status, text: await response.text() };
      });
    const Refusal = Schema.fromJsonString(
      Schema.Struct({ error: Schema.String }),
    );

    const asked = yield* device("code", { client_id: "someone-else" });
    expect(asked.status).toBe(400);
    expect(
      yield* Schema.decodeUnknownEffect(Refusal)(asked.text),
    ).toMatchObject({ error: "invalid_client" });

    const issued = yield* device("code", { client_id: "durablehooks-cli" });
    expect(issued.status).toBe(200);
    const code = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(
        Schema.Struct({ device_code: Schema.String, user_code: Schema.String }),
      ),
    )(issued.text);
    // Approved by its owner, so only the client check stands in the way.
    yield* page.get(`/api/auth/device?user_code=${code.user_code}`);
    expect(
      (yield* page.post("/api/auth/device/approve", {
        userCode: code.user_code,
      })).status,
    ).toBe(200);

    const redeemed = yield* device("token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id: "someone-else",
    });
    expect(redeemed.status).toBe(400);
    expect(
      yield* Schema.decodeUnknownEffect(Refusal)(redeemed.text),
    ).toMatchObject({ error: "invalid_client" });
    expect(redeemed.text).not.toContain("access_token");
  }),
  timeout,
);

test(
  "a dh login code the sign-in system never issued is refused as one it does not know",
  Effect.gen(function* () {
    const page = yield* newcomerBrowser;

    // What the dashboard's device page is answered for it, and says as
    // "This code is not valid" (`apps/web/test/app/AccountScreens.test.ts`).
    const unknown = yield* page.get("/api/auth/device?user_code=ZZZZZZZZ");

    expect(unknown).toMatchObject({
      status: 400,
      body: { error: "invalid_request" },
    });
  }),
  timeout,
);

test(
  "with sign-in on and no address set, the API says where ingest is, to those who may ask",
  Effect.gen(function* () {
    const { apiUrl, webUrl, ingestUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    // The dashboard asks the same question on its own origin.
    const throughWeb = yield* apiAs(webUrl, token);

    const told = yield* owner.addresses.get();
    const toldThroughWeb = yield* throughWeb.addresses.get();
    const nobody = yield* (yield* apiAs(apiUrl)).addresses
      .get()
      .pipe(Effect.flip);

    // The stack is not assumed to be local: the address is the one Alchemy
    // gave the ingest Worker, which the stack passed on to the API Worker.
    expect(told.ingest).toBe(ingestUrl);
    expect(toldThroughWeb.ingest).toBe(ingestUrl);
    // And its own address, for `dh login --api-url`, on either origin.
    expect(told.api).toBe(apiUrl);
    expect(toldThroughWeb.api).toBe(apiUrl);
    expect(nobody._tag).toBe("Unauthorized");
    // The document names no address: there is one source for it.
    const pricing = yield* HttpClient.get(`${webUrl}/pricing`);
    expect(yield* pricing.text).toContain("Plan preview");
    const page = yield* HttpClient.get(`${webUrl}/app`);
    expect(yield* page.text).not.toContain("durablehooks-ingest");
  }),
  timeout,
);

test(
  "the dashboard's origin signs a person in and carries their session to the API",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    const asOwner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* asOwner.workspaces.create({
      payload: { name: "Members" },
    });
    const owner = { email: "owner@example.com", password };

    // As a browser on the dashboard sends it: to its own origin.
    const signIn = (origin: string) =>
      HttpClient.execute(
        HttpClientRequest.post(`${webUrl}/api/auth/sign-in/email`).pipe(
          HttpClientRequest.setHeader("origin", origin),
          HttpClientRequest.bodyJsonUnsafe(owner),
        ),
      );
    const signedIn = yield* signIn(webUrl);
    const fromElsewhere = yield* signIn("https://elsewhere.example");
    const cookie = Cookies.toCookieHeader(signedIn.cookies);
    const get = (path: string, withCookie: boolean) =>
      HttpClient.execute(
        HttpClientRequest.get(`${webUrl}${path}`).pipe(
          withCookie
            ? HttpClientRequest.setHeader("cookie", cookie)
            : (request) => request,
        ),
      );
    const whoami = yield* get("/v1/whoami", true);
    const anonymous = yield* get("/v1/whoami", false);
    const members = yield* get(`/v1/workspaces/${workspace.id}/members`, true);

    expect(signedIn.status).toBe(200);
    expect(cookie).toContain("better-auth.session_token=");
    // A page on another origin cannot sign anyone in here.
    expect(fromElsewhere.status).toBe(403);
    expect(yield* whoami.json).toMatchObject({ _tag: "SignedInUser" });
    expect(anonymous.status).toBe(401);
    expect(members.status).toBe(200);
    expect(yield* members.json).toMatchObject([
      { name: "Owner", email: "owner@example.com", role: "owner" },
    ]);
  }),
  timeout,
);

/** The relay's address for an environment, with a listener's query. */
const relayUrl = (apiUrl: string, environmentId: string, listener: string) =>
  `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environmentId}/relay?${RelaySocket.query(listener, "desk")}`;

test(
  "the relay lets in a session and the environment's own key, and refuses everyone else before the object",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Relay" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    const ownKey = yield* owner.keys.issue({
      params: { environmentId: mine.id },
      payload: { name: "listen" },
    });
    const otherKey = yield* owner.keys.issue({
      params: { environmentId: other.id },
      payload: { name: "elsewhere" },
    });
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const url = relayUrl(apiUrl, mine.id, listener);
    const bearer = (secret: string | Redacted.Redacted<string>) => ({
      authorization: `Bearer ${Redacted.isRedacted(secret) ? Redacted.value(secret) : secret}`,
    });
    const presence = owner.relay
      .presence({ params: { environmentId: mine.id } })
      .pipe(Effect.map((found) => found.listening));

    // Refused before the object is called, in the API's own shape: the
    // credential and access are checked before the upgrade is looked at,
    // so a plain request shows what an upgrade would be told.
    const plain = (headers: Record<string, string>) =>
      Effect.promise(async () => {
        const response = await fetch(
          `${apiUrl}/v1/environments/${mine.id}/relay`,
          { headers },
        );
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      });
    expect(yield* plain({})).toEqual({
      status: 401,
      body: {
        _tag: "Unauthorized",
        message: "Not signed in. Sign in or send an API key.",
      },
    });
    expect(yield* plain(bearer(otherKey.secret))).toEqual({
      status: 403,
      body: {
        _tag: "Forbidden",
        message: "You do not have access to this environment.",
      },
    });
    expect(yield* plain(bearer(token))).toMatchObject({ status: 426 });
    const nobody = yield* RelaySocket.open(url).pipe(Effect.flip);
    const stranger = yield* RelaySocket.open(url, {
      headers: bearer(otherKey.secret),
    }).pipe(Effect.flip);
    expect(nobody._tag).toBe("NotOpened");
    expect(stranger._tag).toBe("NotOpened");
    expect(yield* presence).toBeNull();

    // The environment's own key is welcomed, and is who is listening.
    const program = yield* RelaySocket.open(url, {
      headers: bearer(ownKey.secret),
    });
    expect((yield* program.nextFrame)._tag).toBe("Welcome");
    expect(yield* presence).toMatchObject({
      listener,
      principal: { _tag: "KeyHolder", keyId: ownKey.key.id },
      online: true,
    });
    yield* program.close();

    // A session is welcomed too, and a principal header the caller sends
    // is replaced by the one the API Worker sets.
    const forged = JSON.stringify({
      _tag: "KeyHolder",
      keyId: otherKey.key.id,
      environmentId: mine.id,
    });
    const person = yield* RelaySocket.open(url, {
      headers: { ...bearer(token), [principalHeader]: forged },
    });
    expect((yield* person.nextFrame)._tag).toBe("Welcome");
    expect(yield* presence).toMatchObject({
      listener,
      principal: { _tag: "SignedInUser" },
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "the directory remembers the machine an environment was last listened to from, and only a listener let in is recorded",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Linked" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    const otherKey = yield* owner.keys.issue({
      params: { environmentId: other.id },
      payload: { name: "elsewhere" },
    });
    const newListener = RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const base = `${apiUrl.replace(/^http/, "ws")}/v1/environments/${mine.id}/relay`;
    const asListener = (listener: string, machine: string) =>
      `${base}?${RelaySocket.query(listener, machine)}`;
    const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
    const listed = Effect.map(
      owner.environments.list({ params: { workspaceId: workspace.id } }),
      (all) => all.find((environment) => environment.id === mine.id)?.machine,
    );

    expect(mine.machine).toBeNull();
    expect(yield* listed).toBeNull();

    // A watcher is not a machine listening: nothing is recorded.
    const watcher = yield* RelaySocket.open(
      `${base}?${RelaySocket.watchQuery("now")}`,
      { headers: bearer(token) },
    );
    expect((yield* watcher.nextWatch)._tag).toBe("Watching");
    expect(yield* listed).toBeNull();

    // Nor is a listener refused before the object: another environment's key.
    const refused = yield* RelaySocket.open(
      asListener(yield* newListener, "intruder"),
      { headers: bearer(Redacted.value(otherKey.secret)) },
    ).pipe(Effect.flip);
    expect(refused._tag).toBe("NotOpened");
    expect(yield* listed).toBeNull();

    // A listener let in is recorded by the time its socket is open.
    const before = Date.now();
    const desk = yield* RelaySocket.open(
      asListener(yield* newListener, "Mara's MacBook"),
      { headers: bearer(token) },
    );
    expect((yield* desk.nextFrame)._tag).toBe("Welcome");
    const first = yield* listed;
    expect(first?.name).toBe("Mara's MacBook");
    const firstAt = first ? DateTime.toEpochMillis(first.connectedAt) : 0;
    expect(firstAt).toBeGreaterThanOrEqual(before - 1_000);
    expect(firstAt).toBeLessThanOrEqual(Date.now() + 1_000);
    // Every answer that carries the environment carries it.
    expect(
      (yield* owner.environments.get({ params: { environmentId: mine.id } }))
        .machine,
    ).toEqual(first ?? null);
    // The other environment, where nobody listened, has none.
    expect(
      (yield* owner.environments.get({ params: { environmentId: other.id } }))
        .machine,
    ).toBeNull();

    // A second machine takes over, and replaces the first in the directory.
    const runner = yield* RelaySocket.open(
      asListener(yield* newListener, "ci runner"),
      { headers: bearer(token) },
    );
    expect((yield* runner.nextFrame)._tag).toBe("Welcome");
    const second = yield* listed;
    expect(second?.name).toBe("ci runner");
    expect(
      second ? DateTime.toEpochMillis(second.connectedAt) : 0,
    ).toBeGreaterThanOrEqual(firstAt);

    // Leaving clears nothing: the directory says who connected, not who
    // is there now.
    yield* runner.close();
    expect((yield* listed)?.name).toBe("ci runner");
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a watcher is let in by a session cookie only from a trusted origin, by a bearer token without one, and never with another environment's key",
  Effect.gen(function* () {
    const { apiUrl, webUrl, adminUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Watchers" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    const otherKey = yield* owner.keys.issue({
      params: { environmentId: other.id },
      payload: { name: "elsewhere" },
    });
    // Signed in on the dashboard's origin, as a browser is.
    const signedIn = yield* HttpClient.execute(
      HttpClientRequest.post(`${webUrl}/api/auth/sign-in/email`).pipe(
        HttpClientRequest.setHeader("origin", webUrl),
        HttpClientRequest.bodyJsonUnsafe({
          email: "owner@example.com",
          password,
        }),
      ),
    );
    const cookie = Cookies.toCookieHeader(signedIn.cookies);
    const path = `/v1/environments/${mine.id}/relay?${RelaySocket.watchQuery("now")}`;
    const ws = (base: string) => `${base.replace(/^http/, "ws")}${path}`;
    const elsewhere = "https://elsewhere.example";
    const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

    // The dashboard's own socket: its cookie, from its own origin, through
    // the web Worker.
    const dashboard = yield* RelaySocket.open(ws(webUrl), {
      headers: { cookie, origin: webUrl },
    });
    expect(yield* dashboard.nextWatch).toMatchObject({
      _tag: "Watching",
      missed: false,
    });

    // The same cookie from another page's origin, or from none, is refused
    // before the object, in the API's own shape, whichever address it
    // reaches the API through. The upgrade itself is answered so too.
    const refusedOrigin = {
      status: 403,
      body: {
        _tag: "Forbidden",
        message:
          "Session cookies open the relay only from the dashboard. Send a bearer token.",
      },
    };
    const plain = (base: string, headers: Record<string, string>) =>
      Effect.promise(async () => {
        const response = await fetch(`${base}${path}`, { headers });
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      });
    expect(yield* plain(webUrl, { cookie, origin: elsewhere })).toEqual(
      refusedOrigin,
    );
    expect(yield* plain(webUrl, { cookie })).toEqual(refusedOrigin);
    // The control plane's origin, which sign-in trusts, is not the
    // dashboard's: it does not open a tenant's relay.
    expect(yield* plain(webUrl, { cookie, origin: adminUrl })).toEqual(
      refusedOrigin,
    );
    expect(yield* plain(apiUrl, { cookie, origin: elsewhere })).toEqual(
      refusedOrigin,
    );
    // From the dashboard's origin the check passes, and only the missing
    // upgrade is left to refuse.
    expect(yield* plain(webUrl, { cookie, origin: webUrl })).toMatchObject({
      status: 426,
    });
    const upgradeFromElsewhere = yield* RelaySocket.handshake(
      `${webUrl}${path}`,
      { cookie, origin: elsewhere },
    );
    expect(upgradeFromElsewhere.status).toBe(403);
    expect(JSON.parse(upgradeFromElsewhere.body)).toEqual(refusedOrigin.body);
    const foreign = yield* RelaySocket.open(ws(webUrl), {
      headers: { cookie, origin: elsewhere },
    }).pipe(Effect.flip);
    expect(foreign._tag).toBe("NotOpened");

    // `dh`'s bearer token sends no `Origin`, and needs none.
    const terminal = yield* RelaySocket.open(ws(apiUrl), {
      headers: bearer(token),
    });
    expect((yield* terminal.nextWatch)._tag).toBe("Watching");

    // Another environment's key is refused, as a listener's would be.
    expect(
      yield* plain(apiUrl, bearer(Redacted.value(otherKey.secret))),
    ).toEqual({
      status: 403,
      body: {
        _tag: "Forbidden",
        message: "You do not have access to this environment.",
      },
    });
    const stranger = yield* RelaySocket.open(ws(apiUrl), {
      headers: bearer(Redacted.value(otherKey.secret)),
    }).pipe(Effect.flip);
    expect(stranger._tag).toBe("NotOpened");

    // Both watchers are told what is written.
    yield* owner.routing.apply({
      query: {},
      params: { environmentId: mine.id },
      payload: RoutingDefinition.empty,
    });
    expect(yield* dashboard.nextWatch).toMatchObject({
      _tag: "Change",
      kind: "RoutingApplied",
    });
    expect(yield* terminal.nextWatch).toMatchObject({
      _tag: "Change",
      kind: "RoutingApplied",
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "with sign-in on, a webhook sent to an environment's slug goes down a key holder's relay socket and is settled",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl, webUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Relay deliveries" },
    });
    const environment = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "development" },
    });
    yield* owner.routing.apply({
      query: {},
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: "http://localhost:3000/webhooks", via: "listen" },
        },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });
    const key = yield* owner.keys.issue({
      params: { environmentId: environment.id },
      payload: { name: "laptop" },
    });
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const socket = yield* RelaySocket.open(
      relayUrl(apiUrl, environment.id, listener),
      { headers: { authorization: `Bearer ${Redacted.value(key.secret)}` } },
    );
    expect((yield* socket.nextFrame)._tag).toBe("Welcome");
    const encodeUp = Schema.encodeSync(UpFrame);

    const sent = yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${environment.slug}/stripe`).pipe(
        HttpClientRequest.bodyText('{"live":false}', "application/json"),
      ),
    );
    expect(sent.status).toBe(200);
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* socket.send(encodeUp(new Take({})));
    const job: Down = yield* socket.nextFrame;
    if (job._tag !== "Job") {
      return yield* Effect.die(new Error(`expected a Job, got ${job._tag}`));
    }
    expect(new TextDecoder().decode(job.job.body)).toBe('{"live":false}');
    yield* socket.send(
      encodeUp(
        new Outcome({
          deliveryId: job.job.deliveryId,
          durationMillis: 7,
          outcome: new Responded({
            status: 204,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        }),
      ),
    );

    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId: job.job.deliveryId,
      status: "delivered",
    });
    const detail = yield* owner.deliveries.get({
      params: {
        environmentId: environment.id,
        deliveryId: job.job.deliveryId,
      },
    });
    expect(detail.delivery.status).toBe("delivered");
    expect(detail.attempts).toHaveLength(1);

    // A Waiting notification is not permission to take the next job after closure.
    const waiting = yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${environment.slug}/stripe`).pipe(
        HttpClientRequest.bodyText("pending"),
      ),
    );
    expect(waiting.status).toBe(200);
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    const watcher = yield* RelaySocket.open(
      `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environment.id}/relay?${RelaySocket.watchQuery("now")}`,
      { headers: { authorization: `Bearer ${Redacted.value(key.secret)}` } },
    );
    expect((yield* watcher.nextWatch)._tag).toBe("Watching");
    yield* closeAsOwner(webUrl, workspace.id);
    yield* socket.send(encodeUp(new Take({})));
    expect(
      yield* Effect.race(
        socket.closed.pipe(Effect.map((c) => c.code)),
        socket.nextFrame.pipe(Effect.map((frame) => frame._tag)),
      ),
    ).toBe(1001);
    // A listener disconnect also announces a presence change to watchers.
    expect(
      yield* Effect.race(
        watcher.closed.pipe(Effect.map((c) => c.code)),
        watcher.nextWatch.pipe(Effect.map((frame) => frame._tag)),
      ),
    ).toBe(1001);
  }).pipe(Effect.scoped),
  timeout,
);

/**
 * Runs a statement on the stage's local control database, the file the
 * simulator keeps it in. The stage has two databases (the control database
 * and the ledger); only the control database has the tables asked for.
 */
const inControlDatabase = (
  statement: string,
  ...values: Array<string | number>
) => {
  const names = StageFiles.remember(Test.defaultStage(), StageFiles.noNames());
  let changed = 0;
  for (const id of names.databases) {
    const file = join(
      StageFiles.alchemy,
      "local",
      "d1",
      "cloudflare-runtime-D1DatabaseObject",
      `${StageFiles.durableObjectFile("cloudflare-runtime-D1DatabaseObject", id)}.sqlite`,
    );
    if (!existsSync(file)) continue;
    const db = new Database(file);
    try {
      changed += db.run(statement, values).changes;
    } catch {
      // The ledger, which has none of these tables.
    } finally {
      db.close();
    }
  }
  if (changed === 0) {
    throw new Error(`Nothing in the control database matched: ${statement}`);
  }
};

/** Signs the teammate in, creating the account the first time. */
const teammateToken = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* auth(apiUrl, "/sign-up/email", {
    name: "Teammate",
    email: "teammate@example.com",
    password,
  });
  const signedIn = yield* auth(apiUrl, "/sign-in/email", {
    email: "teammate@example.com",
    password,
  });
  expect(signedIn.status).toBe(200);
  return (yield* Schema.decodeUnknownEffect(Token)(yield* signedIn.json)).token;
});

test(
  "a person's saved views are their own: a teammate sees none, a stranger and a key are refused",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Views" },
    });
    const environment = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const params = { environmentId: environment.id };

    // The owner saves, lists and renames one.
    const saved = yield* owner.savedViews.create({
      params,
      payload: {
        name: "  Failed to app ",
        screen: "deliveries",
        search: { status: "failed", destination: "app" },
      },
    });
    const renamed = yield* owner.savedViews.update({
      params: { ...params, viewId: saved.id },
      payload: { name: "Failing" },
    });
    const resaved = yield* owner.savedViews.update({
      params: { ...params, viewId: saved.id },
      payload: { search: { status: "pending" } },
    });
    const listed = yield* owner.savedViews.list({ params });
    const refusedName = yield* owner.savedViews
      .create({
        params,
        payload: { name: " ", screen: "requests", search: {} },
      })
      .pipe(Effect.flip);
    const refusedSearch = yield* owner.savedViews
      .create({
        params,
        payload: {
          name: "A page",
          screen: "requests",
          search: { before: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC" },
        },
      })
      .pipe(Effect.flip);

    // A stranger, signed in, may not reach the environment at all.
    const teammate = yield* apiAs(apiUrl, yield* teammateToken);
    const stranger = yield* teammate.savedViews
      .list({ params })
      .pipe(Effect.flip);

    // In the workspace, the teammate has views of their own, and none of
    // the owner's, which they cannot reach by its identifier either.
    const { userId } = (yield* teammate.session.whoami()) as {
      readonly userId: string;
    };
    inControlDatabase(
      `insert into "member" ("id", "organizationId", "userId", "role", "createdAt") values (?, ?, ?, ?, ?)`,
      `member-views-${userId}`,
      workspace.id,
      userId,
      "member",
      new Date().toISOString(),
    );
    const teammateSees = yield* teammate.savedViews.list({ params });
    const teammateRenames = yield* teammate.savedViews
      .update({
        params: { ...params, viewId: saved.id },
        payload: { name: "mine now" },
      })
      .pipe(Effect.flip);
    const teammateRemoves = yield* teammate.savedViews
      .remove({ params: { ...params, viewId: saved.id } })
      .pipe(Effect.flip);
    const theirs = yield* teammate.savedViews.create({
      params,
      payload: { name: "Mine", screen: "requests", search: { q: "x" } },
    });

    // A key of the environment has no views.
    const key = yield* owner.keys.issue({ params, payload: { name: "ci" } });
    const asKey = yield* apiAs(apiUrl, key.secret);
    const byKey = yield* asKey.savedViews.list({ params }).pipe(Effect.flip);
    const keySaves = yield* asKey.savedViews
      .create({
        params,
        payload: { name: "ci", screen: "requests", search: { q: "x" } },
      })
      .pipe(Effect.flip);

    const ownerAfter = yield* owner.savedViews.list({ params });
    yield* owner.savedViews.remove({ params: { ...params, viewId: saved.id } });
    const removedTwice = yield* owner.savedViews
      .remove({ params: { ...params, viewId: saved.id } })
      .pipe(Effect.flip);

    expect(saved).toMatchObject({
      name: "Failed to app",
      screen: "deliveries",
      search: { status: "failed", destination: "app" },
    });
    expect(saved.id).toMatch(/^view_/);
    expect(renamed.name).toBe("Failing");
    expect(resaved).toMatchObject({
      name: "Failing",
      search: { status: "pending" },
    });
    expect(listed).toEqual([resaved]);
    expect(refusedName).toMatchObject({
      _tag: "InvalidSavedView",
      field: "name",
    });
    expect(refusedSearch).toMatchObject({
      _tag: "InvalidSavedView",
      field: "search",
    });
    expect(stranger._tag).toBe("Forbidden");
    expect(teammateSees).toEqual([]);
    expect(teammateRenames._tag).toBe("SavedViewNotFound");
    expect(teammateRemoves._tag).toBe("SavedViewNotFound");
    expect(byKey).toMatchObject({
      _tag: "Forbidden",
      message: expect.stringContaining("API keys have no saved views"),
    });
    expect(keySaves._tag).toBe("Forbidden");
    expect(ownerAfter).toEqual([resaved]);
    expect(yield* teammate.savedViews.list({ params })).toEqual([theirs]);
    expect(yield* owner.savedViews.list({ params })).toEqual([]);
    expect(removedTwice._tag).toBe("SavedViewNotFound");
  }),
  timeout,
);

test(
  "signed-out browsers can use their own temporary inbox without sharing cookies or granting tenant access",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    yield* Test.getWhenReady(webUrl + "/start");
    const visit = (init: RequestInit = {}) =>
      Effect.promise(() =>
        fetch(webUrl + "/inbox", { ...init, redirect: "manual" }),
      );
    const offsite = yield* visit({
      method: "POST",
      headers: { origin: "https://example.invalid" },
    });
    expect(offsite.status).toBe(403);
    const created = yield* visit({
      method: "POST",
      headers: { origin: webUrl },
    });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/inbox");
    const setCookie = created.headers.get("set-cookie") ?? "";
    expect(/httponly/i.test(setCookie)).toBe(true);
    expect(/path=\/inbox/i.test(setCookie)).toBe(true);
    const cookie = setCookie.split(";")[0] ?? "";
    const page = yield* visit({ headers: { cookie } });
    expect(page.headers.get("cache-control")).toContain("no-store");
    const html = yield* Effect.promise(() => page.text());
    expect(html.includes('id="capture"')).toBe(true);
    expect(html.includes(cookie.slice(cookie.indexOf("=") + 1))).toBe(false);
    const other = yield* visit();
    expect(
      (yield* Effect.promise(() => other.text())).includes('id="capture"'),
    ).toBe(false);
    const denied = yield* Effect.promise(() =>
      fetch(webUrl + "/v1/workspaces", { headers: { cookie } }),
    );
    expect(denied.status).toBe(401);
  }),
  timeout,
);

test(
  "only the inbox creator with a session can keep the same URL for future managed traffic",
  Effect.gen(function* () {
    const { webUrl, apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Kept inbox" },
    });
    const { id: environmentId } = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const signedIn = yield* auth(apiUrl, "/sign-in/email", {
      email: "owner@example.com",
      password,
    });
    const session = Cookies.toCookieHeader(signedIn.cookies);
    const api = yield* HttpClient.HttpClient;
    const created = yield* Effect.promise(() =>
      fetch(webUrl + "/inbox", {
        method: "POST",
        headers: { origin: webUrl },
        redirect: "manual",
      }),
    );
    const reader = created.headers.get("set-cookie")?.split(";")[0] ?? "";
    const endpoint = webUrl + Guest.offer;
    const preview = yield* api.get(endpoint, { headers: { cookie: reader } });
    const { url, address } = yield* Schema.decodeUnknownEffect(Guest.Offer)(
      yield* preview.json,
    );
    const send = (body: string) =>
      api.execute(
        HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(body)),
      );
    expect((yield* send("private test")).status).toBe(200);
    const claim = (
      cookie: string,
      origin = webUrl,
      id: string = environmentId,
      digest: string = address,
    ) =>
      api.post(endpoint, {
        headers: {
          cookie,
          origin,
          "x-inbox-address": digest,
          "x-environment-id": id,
        },
      });
    const workspacePage = () =>
      api.get(webUrl + "/inbox/workspace", { headers: { cookie: reader } });
    const trial = yield* workspacePage();
    const page = yield* trial.text;
    expect(page.includes("Send example")).toBe(true);
    expect(page.includes("private test")).toBe(true);
    expect(page.includes(reader.split("=")[1] ?? "")).toBe(false);
    expect(trial.headers["x-robots-tag"]).toBe("noindex");
    expect(trial.headers["cache-control"]).toContain("no-store");
    expect(
      (yield* api.post(webUrl + "/inbox/workspace?example=1", {
        headers: { cookie: reader, origin: "https://example.invalid" },
      })).status,
    ).toBe(403);
    const both = session + "; " + reader;
    expect((yield* claim(reader)).status).toBe(401);
    expect((yield* claim(session)).status).toBe(404);
    expect((yield* claim(both, "https://example.invalid")).status).toBe(403);
    expect((yield* claim(both, webUrl, localEnvironment)).status).toBe(403);
    expect(
      (yield* claim(both, webUrl, environmentId, "a".repeat(43))).status,
    ).toBe(409);
    expect((yield* claim(both)).status).toBe(204);
    expect(
      (yield* (yield* workspacePage()).text).includes("Send example"),
    ).toBe(false);
    // Retrying the same claim after a lost response is safe.
    expect((yield* claim(both)).status).toBe(204);
    expect(
      (yield* api.get(endpoint, { headers: { cookie: reader } })).status,
    ).toBe(404);
    expect((yield* send("a".repeat(Guest.maxBytes + 1))).status).toBe(200);
    const activity = yield* owner.requests.list({
      params: { environmentId },
      query: {},
    });
    expect(activity.items.map((i) => i.path)).toEqual([
      "/" + Guest.sourceOf(address),
    ]);
    yield* closeAsOwner(webUrl, workspace.id);
    expect((yield* send("after closure")).status).toBe(404);
  }),
  timeout,
);

test(
  "only a fresh owner can close an unshared free workspace and their last account",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const page = browser(webUrl);
    const email = "closure@example.com";
    yield* page.post("/api/auth/sign-up/email", {
      email,
      password,
      name: "Closure",
    });
    expect(
      (yield* page.post("/api/auth/sign-in/email", { email, password })).status,
    ).toBe(200);
    const create = Effect.fn("create")(function* (name: string) {
      return (yield* Schema.decodeUnknownEffect(
        Schema.Struct({ id: Schema.String }),
      )((yield* page.post("/v1/workspaces", { name })).body)).id;
    });
    const first = yield* create("First");
    const last = yield* create("Last");
    const path = "/v1/workspaces/" + first;
    const close = (
      id: string,
      account: boolean,
      confirmation = account ? "DELETE ACCOUNT" : "DELETE WORKSPACE",
    ) =>
      page.post("/v1/workspaces/" + id + "/close", { account, confirmation });
    const env = yield* page.post(path + "/environments", {
      name: "production",
    });
    expect(env.status).toBe(200);
    // A valid owner cannot act before operators verify the cleanup stack.
    expect((yield* close(first, false)).status).toBe(403);
    expect((yield* page.get(path + "/environments")).body).toEqual([env.body]);
    const enabled = yield* approveClosure.pipe(
      Effect.andThen(page.get("/v1/sign-in")),
      Effect.scoped,
    );
    expect(enabled.body).toMatchObject({ closure: true });
    expect((yield* page.get("/v1/sign-in")).body).not.toHaveProperty("closure");
    expect((yield* close(first, false)).status).toBe(403);
    yield* approveClosure;
    expect((yield* close(first, true)).status).toBe(409);
    expect((yield* close(first, false, "delete")).status).toBe(409);
    const other = browser(webUrl);
    yield* ownerToken;
    yield* other.post("/api/auth/sign-in/email", {
      email: "owner@example.com",
      password,
    });
    expect(
      (yield* other.post(path + "/close", {
        account: false,
        confirmation: "DELETE WORKSPACE",
      })).status,
    ).toBe(403);
    inControlDatabase(
      "insert into member(id,organizationId,userId,role,createdAt) select 'shared-closure',?,id,'member',createdAt from user where email='owner@example.com'",
      first,
    );
    expect((yield* close(first, false)).status).toBe(409);
    inControlDatabase("delete from member where id='shared-closure'");
    inControlDatabase(
      "insert into workspace_plans(workspace_id,plan,updated_at) values (?,'pro',0)",
      first,
    );
    expect((yield* close(first, false)).status).toBe(409);
    inControlDatabase(
      "update workspace_plans set plan='free' where workspace_id=?",
      first,
    );
    expect((yield* page.get(path + "/environments")).body).toEqual([env.body]);
    expect((yield* close(first, false)).status).toBe(200);
    expect((yield* page.get(path + "/environments")).status).toBe(403);
    expect((yield* page.get("/v1/workspaces")).status).toBe(200);
    inControlDatabase(
      "update session set createdAt='2020-01-01T00:00:00.000Z' where userId in (select id from user where email=?)",
      email,
    );
    expect((yield* close(last, true)).status).toBe(403);
    expect(
      (yield* page.post("/api/auth/sign-in/email", { email, password })).status,
    ).toBe(200);
    expect((yield* close(last, true)).status).toBe(200);
    expect((yield* page.get("/v1/workspaces")).status).toBe(401);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "status checks the deployed API and ingress independently and never caches a verdict",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const response = yield* HttpClient.get(webUrl + "/status");
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers.etag).toBeUndefined();
    const body = yield* response.text;
    expect(body).toContain("Sign-in options · Responding");
    expect(body).toContain("Ingest worker · Responding");
    expect(body).toContain("Unknown · These checks do not send webhooks");
  }),
  timeout,
);

test(
  "terms explain how to request deletion when self-service is unavailable",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const response = yield* HttpClient.get(webUrl + "/terms");
    expect(response.status).toBe(200);
    expect(yield* response.text).toContain(
      "Contact support to request account or workspace deletion.",
    );
  }),
  timeout,
);
