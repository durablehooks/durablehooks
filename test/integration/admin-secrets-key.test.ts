/**
 * Rotating the secrets key as an operator does it, through the control
 * plane, run as it is deployed: sign-in on, an operator on
 * `DURABLEHOOKS_OPERATORS`, and the stack deployed again with each keyring
 * the rotation passes through (`DURABLEHOOKS_SECRETS_KEYRING`, the override
 * a local stack takes), as `secrets-key.test.ts` does from the public API.
 *
 * 1. `1:sealing`: a tenant sets a source's secret and reveals a
 *    destination's; a webhook is verified and delivered signed.
 * 2. `1:reading,2:sealing`: the control plane says both versions, each by a
 *    fingerprint, and 2 sealing; the walk re-encrypts the two secrets, and
 *    a second walk finds nothing.
 * 3. `2:sealing`: key 1 is no longer bound, and everything still verifies,
 *    signs and reveals the same, with no secret set again.
 *
 * Also who is refused (a tenant, nobody, a change without the admin
 * origin), what the operator log keeps, and that the public API and the web
 * origin answer these paths as any unknown one.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import { createHmac } from "node:crypto";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Effect, Redacted, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Stack from "./Stack.ts";

process.env["DURABLEHOOKS_AUTH"] = "true";

const operatorEmail = "operator@example.test";
const tenantEmail = `tenant-${crypto.randomUUID().slice(0, 8)}@example.test`;

Stack.setting("DURABLEHOOKS_OPERATORS", operatorEmail);
Stack.setting("DURABLEHOOKS_SIGNUP_ALLOWLIST", tenantEmail);

/** The variable a local stack's keyring is given in. */
const keyringSetting = "DURABLEHOOKS_SECRETS_KEYRING";
// Put back when the file ends; changed below between deploys.
Stack.setting(keyringSetting, "1:sealing");

const { test, stack, redeploy } = Stack.make();

const password = "correct horse battery staple";
const body = '{"id":"evt_rotation","type":"payment_intent.succeeded"}';
const stripeSecret = "whsec_operator_rotation_secret_77";

/** What the receiver here was sent. */
const arrived: Array<{
  readonly headers: Record<string, string>;
  readonly body: string;
}> = [];
let receiver: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  receiver = Bun.serve({
    port: 0,
    fetch: async (request) => {
      arrived.push({
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
      return new Response("thanks");
    },
  });
});

afterAllBun(() => receiver.stop(true));

interface Sent {
  readonly status: number;
  readonly text: string;
  readonly cookie: string;
}

/** One request, as a browser or a program sends it. */
const send = (
  url: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly json?: object;
  } = {},
) =>
  Effect.promise(async (): Promise<Sent> => {
    const headers = new Headers(init.headers);
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(url, {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers,
      redirect: "manual",
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
    return {
      status: response.status,
      text: await response.text(),
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; "),
    };
  });

const json = (sent: Sent): unknown => JSON.parse(sent.text);

/** A call to the admin API with this cookie, from its own origin. */
const admin = (cookie: string, path: string, payload?: object) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    return yield* send(`${adminUrl}${path}`, {
      headers: { cookie, origin: adminUrl },
      ...(payload === undefined ? {} : { json: payload }),
    });
  });

/** Signs up on the API; a second time changes nothing. */
const signUp = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    return yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name: email.split("@")[0], email, password },
    });
  });

/** Signs in on an origin with a password. */
const signIn = (origin: string, email: string) =>
  send(`${origin}/api/auth/sign-in/email`, {
    headers: { origin },
    json: { email, password },
  });

/** The operator, signed in on the admin origin: its cookie. */
const operatorCookie = Effect.gen(function* () {
  const { adminUrl } = yield* stack;
  yield* signUp(operatorEmail);
  yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
  const signedIn = yield* signIn(adminUrl, operatorEmail);
  expect(signedIn.status).toBe(200);
  return signedIn.cookie;
});

const SignedIn = Schema.Struct({ token: Schema.String });

/** The tenant, signed up and signed in on the API: its token and cookie. */
const tenant = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* signUp(tenantEmail);
  const signedIn = yield* signIn(apiUrl, tenantEmail);
  const { token } = yield* Schema.decodeUnknownEffect(SignedIn)(json(signedIn));
  return { token, cookie: signedIn.cookie };
});

const Keys = Schema.Struct({
  environments: Schema.Int,
  reading: Schema.Struct({
    _tag: Schema.Literal("Answered"),
    environmentId: Schema.String,
    sealing: Schema.Int,
    keys: Schema.Array(
      Schema.Struct({
        version: Schema.Int,
        fingerprint: Schema.NullOr(Schema.String),
      }),
    ),
  }),
});

const Page = Schema.Struct({
  asked: Schema.Int,
  resealed: Schema.Int,
  unreadable: Schema.Array(Schema.Unknown),
  notAsked: Schema.Array(Schema.Unknown),
  next: Schema.NullOr(Schema.String),
});

/** What the control plane says the service runs with. */
const keysInUse = (cookie: string) =>
  Effect.gen(function* () {
    const sent = yield* admin(cookie, "/v1/secrets-key");
    expect(sent.status).toBe(200);
    return yield* Schema.decodeUnknownEffect(Keys)(json(sent));
  });

/** Every page of a walk, from the start, as the screen asks for them. */
const walk = (cookie: string, reason: string) =>
  Effect.gen(function* () {
    const pages = [];
    let after: string | null = null;
    do {
      const sent: Sent = yield* admin(cookie, "/v1/secrets-key/reseal", {
        ...(after === null ? {} : { after }),
        reason,
      });
      expect(sent.status).toBe(200);
      const page = yield* Schema.decodeUnknownEffect(Page)(json(sent));
      pages.push(page);
      after = page.next;
    } while (after !== null);
    return pages;
  });

/** Deploys the stack again with another keyring. */
const withKeyring = (keyring: string) =>
  Effect.gen(function* () {
    // `Stack.setting` above puts the variable back when the file ends.
    process.env[keyringSetting] = keyring;
    yield* redeploy;
  });

/** Stripe's header for the body at now, signed as Stripe signs. */
const stripeSignature = Effect.map(DateTime.now, (now) => {
  const t = Math.floor(DateTime.toEpochMillis(now) / 1000);
  return `t=${t},v1=${createHmac("sha256", stripeSecret).update(`${t}.${body}`).digest("hex")}`;
});

/** Whether a Stripe signature header verifies the body. */
const stripeVerifies = (header: string | undefined) => {
  const t = /t=(\d+)/.exec(header ?? "")?.[1] ?? "";
  return (header ?? "")
    .split(",")
    .includes(
      `v1=${createHmac("sha256", stripeSecret).update(`${t}.${body}`).digest("hex")}`,
    );
};

/** Whether a Standard Webhooks library would accept the arrival. */
const standardVerifies = (
  arrival: { readonly headers: Record<string, string>; readonly body: string },
  secret: string,
) => {
  const id = arrival.headers["webhook-id"] ?? "";
  const timestamp = arrival.headers["webhook-timestamp"] ?? "";
  const expected = `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${id}.${timestamp}.${arrival.body}`)
    .digest("base64")}`;
  return (arrival.headers["webhook-signature"] ?? "")
    .split(" ")
    .includes(expected);
};

const fingerprint = /^[0-9a-f]{16}$/;

test(
  "an operator rotates the secrets key: both versions shown by fingerprint, every environment re-encrypted, the old one retired with nothing set again",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const owner = yield* tenant;
    const api = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(owner.token),
      ),
    });
    const workspace = yield* api.workspaces.create({
      payload: { name: "Rotating Ltd" },
    });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    // A second environment, with no secret: asked, and nothing to do.
    yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "staging" },
    });
    yield* api.routing.apply({
      query: {},
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        sources: { stripe: { verify: "stripe" } },
        destinations: { app: { url: `http://localhost:${receiver.port}/` } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });
    const revealed = api.secrets
      .revealDestination({
        params: {
          environmentId: environment.id,
          destination: DestinationName.make("app"),
        },
      })
      .pipe(Effect.map((answer) => Redacted.value(answer.secret)));

    /** Sends a webhook, signed, and waits for its delivery to arrive. */
    const delivered = Effect.gen(function* () {
      const before = arrived.length;
      const response = yield* HttpClient.execute(
        HttpClientRequest.post(
          `${ingestUrl}/in/${environment.slug}/stripe`,
        ).pipe(
          HttpClientRequest.setHeaders({
            "stripe-signature": yield* stripeSignature,
          }),
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      );
      expect(response.status).toBe(200);
      return yield* Effect.suspend(() =>
        arrived.length > before
          ? Effect.succeed(arrived[arrived.length - 1]!)
          : Effect.fail("waiting"),
      ).pipe(
        Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 100 }),
        Effect.orDie,
      );
    });

    // 1. One key: both secrets are sealed under it.
    yield* api.secrets.setSource({
      params: {
        environmentId: environment.id,
        source: SourceName.make("stripe"),
      },
      payload: { secret: Redacted.make(stripeSecret) },
    });
    const destination = yield* revealed;
    const one = yield* delivered;
    expect(stripeVerifies(one.headers["stripe-signature"])).toBe(true);
    expect(standardVerifies(one, destination)).toBe(true);
    const before = yield* keysInUse(cookie);
    expect(before.environments).toBe(2);
    expect(before.reading.sealing).toBe(1);
    expect(before.reading.keys.map((key) => key.version)).toEqual([1]);
    const first = before.reading.keys[0]!.fingerprint;
    expect(first).toMatch(fingerprint);

    // 2. Key 2 seals, key 1 still reads: both shown, the same key 1.
    yield* withKeyring("1:reading,2:sealing");
    const during = yield* keysInUse(cookie);
    expect(during.reading.sealing).toBe(2);
    expect(during.reading.keys.map((key) => key.version)).toEqual([1, 2]);
    expect(during.reading.keys[0]!.fingerprint).toBe(first);
    expect(during.reading.keys[1]!.fingerprint).toMatch(fingerprint);
    expect(during.reading.keys[1]!.fingerprint).not.toBe(first);
    // Nothing of a secret in the answer.
    const answered = (yield* admin(cookie, "/v1/secrets-key")).text;
    expect(answered).not.toContain(stripeSecret.slice(-4));
    expect(answered).not.toContain(destination.slice(-4));

    const moved = yield* walk(cookie, "rotating to version 2");
    const again = yield* walk(cookie, "making sure");
    expect(moved).toEqual([
      { asked: 2, resealed: 2, unreadable: [], notAsked: [], next: null },
    ]);
    expect(again).toEqual([
      { asked: 2, resealed: 0, unreadable: [], notAsked: [], next: null },
    ]);

    // 3. Key 1 retired: what was under it was moved, so all still works.
    yield* withKeyring("2:sealing");
    const after = yield* keysInUse(cookie);
    expect(after.reading.sealing).toBe(2);
    expect(after.reading.keys.map((key) => key.version)).toEqual([2]);
    expect(after.reading.keys[0]!.fingerprint).toBe(
      during.reading.keys[1]!.fingerprint,
    );
    const three = yield* delivered;
    expect(stripeVerifies(three.headers["stripe-signature"])).toBe(true);
    expect(standardVerifies(three, destination)).toBe(true);
    expect(three.headers["x-durablehooks-verified"]).toBe("true");
    expect(yield* revealed).toBe(destination);

    // The log: a row per page, with the reason and no target; the reads
    // are not in it.
    const log = yield* admin(cookie, "/v1/log?action=secrets-key.reseal");
    expect(log.status).toBe(200);
    expect((json(log) as { items: ReadonlyArray<unknown> }).items).toEqual([
      expect.objectContaining({
        action: "secrets-key.reseal",
        operatorEmail,
        target: null,
        reason: "making sure",
        outcome: "succeeded",
      }),
      expect.objectContaining({
        action: "secrets-key.reseal",
        target: null,
        reason: "rotating to version 2",
        outcome: "succeeded",
      }),
    ]);
  }),
  { timeout: 300_000 },
);

test(
  "a tenant, nobody signed in and a change from another origin are refused",
  Effect.gen(function* () {
    const { adminUrl, apiUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const owner = yield* tenant;
    const reseal = { reason: "not allowed" };

    const tenantRead = yield* admin(owner.cookie, "/v1/secrets-key");
    const tenantWalk = yield* admin(
      owner.cookie,
      "/v1/secrets-key/reseal",
      reseal,
    );
    const nobodyRead = yield* send(`${adminUrl}/v1/secrets-key`);
    const nobodyWalk = yield* send(`${adminUrl}/v1/secrets-key/reseal`, {
      headers: { origin: adminUrl },
      json: reseal,
    });
    const elsewhere = yield* send(`${adminUrl}/v1/secrets-key/reseal`, {
      headers: { cookie, origin: apiUrl },
      json: reseal,
    });
    const noOrigin = yield* send(`${adminUrl}/v1/secrets-key/reseal`, {
      headers: { cookie },
      json: reseal,
    });
    const noReason = yield* admin(cookie, "/v1/secrets-key/reseal", {});

    expect(
      [tenantRead, tenantWalk, nobodyRead, nobodyWalk, elsewhere, noOrigin].map(
        (sent) => sent.status,
      ),
    ).toEqual([403, 403, 401, 401, 403, 403]);
    expect(noReason.status).toBe(400);
    // Refused before anything was done, so nothing was logged.
    const log = yield* admin(cookie, "/v1/log?action=secrets-key.reseal");
    expect(log.text).not.toContain("not allowed");
  }),
  Stack.timeout,
);

test(
  "the public API and the web origin answer the secrets key's paths as any unknown path",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    for (const origin of [apiUrl, webUrl]) {
      const unknownGet = yield* send(`${origin}/v1/no-such-path`, {
        headers: { cookie },
      });
      const unknownPost = yield* send(`${origin}/v1/no-such-path`, {
        headers: { cookie, origin },
        json: { reason: "x" },
      });
      const read = yield* send(`${origin}/v1/secrets-key`, {
        headers: { cookie },
      });
      const walked = yield* send(`${origin}/v1/secrets-key/reseal`, {
        headers: { cookie, origin },
        json: { reason: "x" },
      });
      expect(unknownGet.status).toBe(404);
      expect([read.status, read.text]).toEqual([
        unknownGet.status,
        unknownGet.text,
      ]);
      expect([walked.status, walked.text]).toEqual([
        unknownPost.status,
        unknownPost.text,
      ]);
    }
  }),
  Stack.timeout,
);
