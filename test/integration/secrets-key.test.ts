/**
 * Rotating the secrets key through the stack, run as it is deployed:
 * sign-in on, an operator on `DURABLEHOOKS_OPERATORS`, and the stack
 * deployed again with each keyring the rotation passes through
 * (`DURABLEHOOKS_SECRETS_KEYRING`, the override a local stack takes,
 * `SecretsKeyring.setting`): three deploys in all. Each time webhooks are
 * sent in through ingest, verified, and delivered to a receiver here
 * signed with the destination's secret, both checked as a provider's and
 * a Standard Webhooks library would.
 *
 * Two environments go through it, so one rotation shows both what an
 * operator's re-encrypting does and what retiring a key without it does:
 *
 * 1. `1:sealing`: a tenant sets each one's source secret and reveals its
 *    destination's, all sealed under key 1.
 * 2. `1:reading,2:sealing`: what was set under 1 still verifies, signs and
 *    reveals the same, and what is set now is sealed under 2 and works
 *    beside it. The control plane says both versions, each by a
 *    fingerprint, and 2 sealing; the operator's walk re-encrypts every
 *    environment after the first (the walk's `after`, as **Continue**
 *    sends it), which keeps a secret under key 1.
 * 3. `2:sealing`: key 1 is no longer bound. Where the walk went, everything
 *    still verifies, signs and reveals the same, with nothing set again.
 *    Where it did not, a source with a secret still under 1 cannot be
 *    checked (503, never a verdict); setting the secrets anew, under 2,
 *    puts it right, and a walk from the start then finds nothing to do.
 *
 * Also who is refused (a tenant, nobody, a change without the admin
 * origin), what the operator log keeps, and that the public API and the web
 * origin answer these paths as any unknown one. The re-encrypting use case
 * itself is `adapters/sqlite`'s `Reseal.test.ts`.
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
import { DateTime, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Lanes from "./Lanes.ts";
import * as Stack from "./Stack.ts";

const operatorEmail = "operator@example.test";
const tenantEmail = Lanes.person("secrets-key", "tenant");

/** The variable a local stack's keyring is given in. */
const keyringSetting = "DURABLEHOOKS_SECRETS_KEYRING";

// Sign-in on, in a lane of its own (`Lanes.ts`), first deployed with the
// keyring `1:sealing` and deployed again below with others: the walk
// covers every environment of the stack, so no other file's are on it.
const { test, stack, redeploy } = Stack.make({
  operators: [operatorEmail],
  signUp: [tenantEmail],
});

const password = "correct horse battery staple";
const body = '{"id":"evt_rotation","type":"payment_intent.succeeded"}';

interface Arrival {
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Who waits for the receiver's next arrival. */
const waiting: Array<(arrival: Arrival) => void> = [];
let receiver: ReturnType<typeof Bun.serve>;

/** The next arrival after this moment: told by the receiver, not polled. */
const nextArrival = (): Promise<Arrival> =>
  new Promise((resolve) => waiting.push(resolve));

beforeAllBun(() => {
  receiver = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const arrival = {
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      };
      for (const tell of waiting.splice(0)) tell(arrival);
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

/**
 * Every page of a walk, as the screen asks for them: from the start, or
 * after an environment, as **Continue** goes on from where a pass stopped.
 */
const walk = (cookie: string, reason: string, from: string | null = null) =>
  Effect.gen(function* () {
    const pages = [];
    let after: string | null = from;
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
  redeploy({ [keyringSetting]: keyring });

/** Stripe's header for the body at now, signed as Stripe signs. */
const stripeSignature = (secret: string) =>
  Effect.map(DateTime.now, (now) => {
    const t = Math.floor(DateTime.toEpochMillis(now) / 1000);
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  });

/** Whether a Stripe signature header verifies the body with `secret`. */
const stripeVerifies = (header: string | undefined, secret: string) => {
  const t = /t=(\d+)/.exec(header ?? "")?.[1] ?? "";
  return (header ?? "")
    .split(",")
    .filter((part) => part.startsWith("v1="))
    .includes(
      `v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`,
    );
};

/**
 * Whether a Standard Webhooks library would accept the arrival with this
 * secret: an HMAC-SHA256 of `<id>.<timestamp>.<body>` with the base64 after
 * `whsec_`, among the signatures in the header.
 */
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
const source = SourceName.make("stripe");
const app = DestinationName.make("app");

test(
  "the secrets key moves to another version: an operator shows both by fingerprint and re-encrypts every environment it walks, which then needs nothing set again once the old one retires; one it did not walk keeps working until then, and is no verdict after until its secrets are set anew",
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
    const routing = Schema.decodeUnknownSync(RoutingDefinition)({
      sources: { stripe: { verify: "stripe" } },
      destinations: { app: { url: `http://localhost:${receiver.port}/` } },
      connections: [{ source: "stripe", destination: "app" }],
    });
    // Three environments, taken in the order of their identifiers, as the
    // walk goes: it goes on after the first, and never re-encrypts it; the
    // third has no secret, asked and nothing to do.
    const made = [];
    for (const name of ["one", "two", "three"]) {
      made.push(
        yield* api.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      );
    }
    const [unwalked, walked] = made.sort((a, b) => (a.id < b.id ? -1 : 1));
    if (unwalked === undefined || walked === undefined) {
      return yield* Effect.die("three environments were made");
    }
    for (const environment of [unwalked, walked]) {
      yield* api.routing.apply({
        query: {},
        params: { environmentId: environment.id },
        payload: routing,
      });
    }

    type Environment = typeof unwalked;
    const setSource = (
      environment: Environment,
      secret: string,
      keepPreviousSeconds = 0,
    ) =>
      api.secrets.setSource({
        params: { environmentId: environment.id, source },
        payload: { secret: Redacted.make(secret), keepPreviousSeconds },
      });
    const revealed = (environment: Environment) =>
      api.secrets
        .revealDestination({
          params: { environmentId: environment.id, destination: app },
        })
        .pipe(Effect.map((answer) => Redacted.value(answer.secret)));

    /** Sends a webhook signed with `secret`: ingest's status. */
    const send = (environment: Environment, secret: string) =>
      Effect.gen(function* () {
        const response = yield* HttpClient.execute(
          HttpClientRequest.post(
            `${ingestUrl}/in/${environment.slug}/stripe`,
          ).pipe(
            HttpClientRequest.setHeaders({
              "stripe-signature": yield* stripeSignature(secret),
            }),
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        );
        return response.status;
      });

    /** Sends one, and waits for its delivery to arrive. */
    const delivered = (environment: Environment, secret: string) =>
      Effect.gen(function* () {
        // Waiting before sending, so an arrival quicker than the answer
        // is not missed.
        const arrival = nextArrival();
        expect(yield* send(environment, secret)).toBe(200);
        return yield* Effect.promise(() => arrival).pipe(
          Effect.timeoutOrElse({
            duration: "20 seconds",
            orElse: () => Effect.die("the delivery did not arrive"),
          }),
        );
      });

    // 1. One key: every secret is sealed under it.
    const walkedSecret = "whsec_operator_rotation_secret_77";
    yield* setSource(walked, walkedSecret);
    const walkedDestination = yield* revealed(walked);
    const one = yield* delivered(walked, walkedSecret);
    expect(stripeVerifies(one.headers["stripe-signature"], walkedSecret)).toBe(
      true,
    );
    expect(standardVerifies(one, walkedDestination)).toBe(true);

    const first = "whsec_rotation_first_secret_1111";
    yield* setSource(unwalked, first);
    const destination = yield* revealed(unwalked);
    const oneUnwalked = yield* delivered(unwalked, first);
    expect(stripeVerifies(oneUnwalked.headers["stripe-signature"], first)).toBe(
      true,
    );
    expect(standardVerifies(oneUnwalked, destination)).toBe(true);

    const before = yield* keysInUse(cookie);
    expect(before.environments).toBe(3);
    expect(before.reading.sealing).toBe(1);
    expect(before.reading.keys.map((key) => key.version)).toEqual([1]);
    const firstFingerprint = before.reading.keys[0]!.fingerprint;
    expect(firstFingerprint).toMatch(fingerprint);

    // 2. Key 2 seals, key 1 still reads: both shown, the same key 1.
    yield* withKeyring("1:reading,2:sealing");
    const during = yield* keysInUse(cookie);
    expect(during.reading.sealing).toBe(2);
    expect(during.reading.keys.map((key) => key.version)).toEqual([1, 2]);
    expect(during.reading.keys[0]!.fingerprint).toBe(firstFingerprint);
    expect(during.reading.keys[1]!.fingerprint).toMatch(fingerprint);
    expect(during.reading.keys[1]!.fingerprint).not.toBe(firstFingerprint);
    // Nothing of a secret in the answer.
    const answered = (yield* admin(cookie, "/v1/secrets-key")).text;
    for (const secret of [
      walkedSecret,
      walkedDestination,
      first,
      destination,
    ]) {
      expect(answered).not.toContain(secret.slice(-4));
    }

    // What was set under key 1 still verifies, signs and reveals the same.
    const two = yield* delivered(unwalked, first);
    expect(stripeVerifies(two.headers["stripe-signature"], first)).toBe(true);
    expect(standardVerifies(two, destination)).toBe(true);
    expect(yield* revealed(unwalked)).toBe(destination);

    // Rolled now, so under key 2, with the old ones kept beside them.
    const second = "whsec_rotation_second_secret_2222";
    yield* setSource(unwalked, second, 3600);
    const rolled = yield* api.secrets.rollDestination({
      params: { environmentId: unwalked.id, destination: app },
      payload: { keepPreviousSeconds: 3600 },
    });
    const rolledDestination = Redacted.value(rolled.secret);
    const both = yield* delivered(unwalked, second);
    expect(stripeVerifies(both.headers["stripe-signature"], second)).toBe(true);
    expect(standardVerifies(both, rolledDestination)).toBe(true);
    expect(standardVerifies(both, destination)).toBe(true);
    expect(
      (yield* delivered(unwalked, first)).headers["x-durablehooks-verified"],
    ).toBe("true");

    // The operator's walk, after the first environment: the walked one's
    // two secrets re-encrypted, the third asked and nothing to do.
    const moved = yield* walk(cookie, "rotating to version 2", unwalked.id);
    expect(moved).toEqual([
      { asked: 2, resealed: 2, unreadable: [], notAsked: [], next: null },
    ]);

    // 3. Key 1 retired.
    yield* withKeyring("2:sealing");
    const after = yield* keysInUse(cookie);
    expect(after.reading.sealing).toBe(2);
    expect(after.reading.keys.map((key) => key.version)).toEqual([2]);
    expect(after.reading.keys[0]!.fingerprint).toBe(
      during.reading.keys[1]!.fingerprint,
    );

    // Where the walk went, what was under key 1 was moved, so all still
    // works, with nothing set again.
    const three = yield* delivered(walked, walkedSecret);
    expect(
      stripeVerifies(three.headers["stripe-signature"], walkedSecret),
    ).toBe(true);
    expect(standardVerifies(three, walkedDestination)).toBe(true);
    expect(three.headers["x-durablehooks-verified"]).toBe("true");
    expect(yield* revealed(walked)).toBe(walkedDestination);

    // Where it did not, what is still under key 1 cannot be read, so the
    // source cannot be checked, and is no verdict.
    expect(yield* send(unwalked, second)).toBe(503);

    // Set anew, everything is under key 2 alone, and works again.
    const third = "whsec_rotation_third_secret_3333";
    yield* setSource(unwalked, third);
    const fresh = yield* api.secrets.rollDestination({
      params: { environmentId: unwalked.id, destination: app },
      payload: { keepPreviousSeconds: 0 },
    });
    const threeUnwalked = yield* delivered(unwalked, third);
    expect(
      stripeVerifies(threeUnwalked.headers["stripe-signature"], third),
    ).toBe(true);
    expect(standardVerifies(threeUnwalked, Redacted.value(fresh.secret))).toBe(
      true,
    );
    expect(standardVerifies(threeUnwalked, rolledDestination)).toBe(false);

    // A walk from the start finds nothing left to move.
    const again = yield* walk(cookie, "making sure");
    expect(again).toEqual([
      { asked: 3, resealed: 0, unreadable: [], notAsked: [], next: null },
    ]);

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
