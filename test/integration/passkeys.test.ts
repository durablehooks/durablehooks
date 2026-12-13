/**
 * Passkeys, on a stack served on `localhost`, where they are offered and
 * bound to `localhost` (`apps/api/src/RelyingParty.ts`). Sign-in is on and
 * there is no mail; an operator is on the operators' list.
 *
 * A person signed in on the dashboard's origin adds a passkey and signs in
 * with it instead of the password, as a browser would, with a software
 * authenticator in the browser's place (`Authenticator.ts`). What the
 * sign-in system must refuse it refuses: a spoiled signature, a challenge
 * answered twice, a page on another origin, a disabled account, someone
 * else's passkey, a removed one, and too many tries from one address. On
 * the control plane's origin an operator signs in with theirs and the log
 * says so, anyone else's passkey gets no cookie and keeps no session, and
 * nothing else of passkeys is there.
 */
import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Effect, Schema } from "effect";
import * as Authenticator from "./Authenticator.ts";
import * as Lanes from "./Lanes.ts";
import * as Stack from "./Stack.ts";

/** Addresses no other file or run used. */
const address = (who: string) => Lanes.person("passkeys", who);
const people = {
  operator: address("operator"),
  owner: address("owner"),
  other: address("other"),
  disabled: address("disabled"),
  removes: address("removes"),
  tenant: address("tenant"),
};

// Sign-in on, no mail (the `hosted` lane, `Lanes.ts`).
const { test, stack } = Stack.make({
  operators: [people.operator],
  signUp: Object.values(people).filter((email) => email !== people.operator),
});
const { timeout } = Stack;

const password = "correct horse battery staple";

const send = (url: string, init?: Parameters<typeof Authenticator.send>[1]) =>
  Effect.promise(() => Authenticator.send(url, init));

/** The stack, once the sign-in system answers. */
const ready = Effect.gen(function* () {
  const urls = yield* stack;
  yield* Test.getWhenReady(`${urls.apiUrl}/api/auth/ok`);
  yield* Test.getWhenReady(`${urls.adminUrl}/v1/operator-sign-in`);
  return urls;
});

const SignedIn = Schema.Struct({
  token: Schema.String,
  user: Schema.Struct({ id: Schema.String }),
});

/**
 * Signs `email` up, if no test has yet, and in on the dashboard's origin
 * with the password: the account, and the session's cookie.
 */
const person = (email: string) =>
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    yield* send(`${webUrl}/api/auth/sign-up/email`, {
      headers: { origin: webUrl },
      json: { name: email.split("@")[0] ?? email, email, password },
    });
    const signedIn = yield* send(`${webUrl}/api/auth/sign-in/email`, {
      headers: { origin: webUrl },
      json: { email, password },
    });
    expect(signedIn.status).toBe(200);
    const { token, user } = yield* Schema.decodeUnknownEffect(SignedIn)(
      signedIn.body,
    );
    return { email, userId: user.id, token, cookie: signedIn.cookie };
  });

/** A person with a passkey added on the dashboard: its authenticator. */
const withPasskey = (email: string, name = "Laptop") =>
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const account = yield* person(email);
    const authenticator = yield* Effect.promise(Authenticator.make);
    const { added } = yield* Effect.promise(() =>
      Authenticator.add(authenticator, {
        origin: webUrl,
        cookie: account.cookie,
        name,
      }),
    );
    expect(added.status).toBe(200);
    return { ...account, authenticator };
  });

const Passkey = Schema.Struct({
  id: Schema.String,
  name: Schema.NullishOr(Schema.String),
  credentialID: Schema.String,
  createdAt: Schema.String,
});
const Passkeys = Schema.Array(Passkey);

/** The passkeys the account `cookie` is signed in to has, as it lists them. */
const listed = (cookie: string) =>
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const answer = yield* send(
      `${webUrl}/api/auth/passkey/list-user-passkeys`,
      {
        headers: { cookie },
      },
    );
    expect(answer.status).toBe(200);
    return yield* Schema.decodeUnknownEffect(Passkeys)(answer.body);
  });

const Session = Schema.NullOr(
  Schema.Struct({
    user: Schema.Struct({ id: Schema.String, email: Schema.String }),
  }),
);

/** Who a cookie is signed in as on `origin`, or `null`. */
const sessionOf = (origin: string, cookie: string) =>
  Effect.gen(function* () {
    const answer = yield* send(`${origin}/api/auth/get-session`, {
      headers: { cookie },
    });
    return yield* Schema.decodeUnknownEffect(Session)(answer.body);
  });

test(
  "how to sign in says passkeys are offered here, on the API and the control plane",
  Effect.gen(function* () {
    const { apiUrl, adminUrl } = yield* ready;

    const methods = yield* send(`${apiUrl}/v1/sign-in`);
    const operators = yield* send(`${adminUrl}/v1/operator-sign-in`);

    expect(methods.body).toEqual({
      mail: false,
      passkeys: true,
      closure: true,
    });
    expect(operators.status).toBe(200);
    expect(operators.body).toEqual({ passkeys: true });
  }),
  timeout,
);

test(
  "a person adds a passkey on the dashboard and signs in with it, as themselves",
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const owner = yield* person(people.owner);
    const authenticator = yield* Effect.promise(Authenticator.make);

    const { options, added } = yield* Effect.promise(() =>
      Authenticator.add(authenticator, {
        origin: webUrl,
        cookie: owner.cookie,
        name: "Work laptop",
      }),
    );
    const passkeys = yield* listed(owner.cookie);
    const { answer } = yield* Effect.promise(() =>
      Authenticator.signIn(authenticator, { origin: webUrl }),
    );
    const session = yield* sessionOf(webUrl, answer.cookie);

    // Bound to `localhost`, discoverable, and verifying its person.
    expect(options.body).toMatchObject({
      rp: { id: "localhost", name: "Durablehooks" },
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
    });
    expect(added.status).toBe(200);
    expect(passkeys).toHaveLength(1);
    expect(passkeys[0]).toMatchObject({
      name: "Work laptop",
      credentialID: authenticator.credentialId,
    });
    expect(answer.status).toBe(200);
    expect(Authenticator.setsSession(answer)).toBe(true);
    expect(session?.user).toEqual({ id: owner.userId, email: people.owner });
  }),
  timeout,
);

test(
  "a spoiled signature, a challenge answered twice and another origin's page are refused",
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const owner = yield* withPasskey(people.other, "Phone");
    const { authenticator } = owner;

    const spoiled = yield* Effect.promise(() =>
      Authenticator.signIn(authenticator, {
        origin: webUrl,
        spoil: { signature: true },
      }),
    );
    const elsewhere = yield* Effect.promise(() =>
      Authenticator.signIn(authenticator, {
        origin: webUrl,
        page: "https://elsewhere.example",
      }),
    );
    const first = yield* Effect.promise(() =>
      Authenticator.signIn(authenticator, { origin: webUrl }),
    );
    const replayed = yield* Effect.promise(() =>
      Authenticator.answerWith(webUrl, first.sent),
    );

    for (const refused of [spoiled.answer, elsewhere.answer, replayed]) {
      expect([400, 401]).toContain(refused.status);
      expect(Authenticator.setsSession(refused)).toBe(false);
    }
    expect(spoiled.answer.body).toMatchObject({
      code: "AUTHENTICATION_FAILED",
    });
    expect(elsewhere.answer.body).toMatchObject({
      code: "AUTHENTICATION_FAILED",
    });
    expect(replayed.body).toMatchObject({ code: "CHALLENGE_NOT_FOUND" });
    // The one honest answer signed in.
    expect(first.answer.status).toBe(200);
  }),
  timeout,
);

test(
  "nobody lists, renames or removes another account's passkey, and a removed one signs nobody in",
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const owner = yield* withPasskey(people.removes, "Desk key");
    const stranger = yield* person(people.tenant);
    const [mine] = yield* listed(owner.cookie);
    const id = mine?.id ?? "";

    const theirs = yield* listed(stranger.cookie);
    const renamed = yield* send(`${webUrl}/api/auth/passkey/update-passkey`, {
      headers: { cookie: stranger.cookie, origin: webUrl },
      json: { id, name: "Mine now" },
    });
    const removed = yield* send(`${webUrl}/api/auth/passkey/delete-passkey`, {
      headers: { cookie: stranger.cookie, origin: webUrl },
      json: { id },
    });
    const untouched = yield* listed(owner.cookie);

    expect(theirs.map((passkey) => passkey.id)).not.toContain(id);
    expect(renamed.status).toBe(401);
    expect(removed.status).toBe(401);
    expect(untouched).toEqual([
      expect.objectContaining({ id, name: "Desk key" }),
    ]);

    // The owner may: renamed, then removed, it no longer signs in.
    const ownRename = yield* send(`${webUrl}/api/auth/passkey/update-passkey`, {
      headers: { cookie: owner.cookie, origin: webUrl },
      json: { id, name: "Old desk key" },
    });
    const afterRename = yield* listed(owner.cookie);
    const ownRemove = yield* send(`${webUrl}/api/auth/passkey/delete-passkey`, {
      headers: { cookie: owner.cookie, origin: webUrl },
      json: { id },
    });
    const afterRemove = yield* listed(owner.cookie);
    const { answer } = yield* Effect.promise(() =>
      Authenticator.signIn(owner.authenticator, { origin: webUrl }),
    );

    expect(ownRename.status).toBe(200);
    expect(afterRename[0]?.name).toBe("Old desk key");
    expect(ownRemove.status).toBe(200);
    expect(afterRemove).toEqual([]);
    expect(answer.status).toBe(401);
    expect(answer.body).toMatchObject({ code: "PASSKEY_NOT_FOUND" });
    expect(Authenticator.setsSession(answer)).toBe(false);
  }),
  timeout,
);

test(
  "a passkey is added only from a browser's session, never with a bearer token",
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const account = yield* person(people.tenant);
    const authenticator = yield* Effect.promise(Authenticator.make);

    const { options } = yield* Effect.promise(() =>
      Authenticator.add(authenticator, {
        origin: webUrl,
        cookie: "",
        headers: { authorization: `Bearer ${account.token}` },
      }),
    );

    expect(options.status).toBe(403);
    expect(options.body).toMatchObject({
      code: "PASSKEY_NEEDS_BROWSER_SESSION",
    });
  }),
  timeout,
);

/** The operator, signed in on the control plane with a password: its cookie. */
const operatorCookie = Effect.gen(function* () {
  const { adminUrl } = yield* ready;
  yield* person(people.operator);
  const signedIn = yield* send(`${adminUrl}/api/auth/sign-in/email`, {
    headers: { origin: adminUrl },
    json: { email: people.operator, password },
  });
  expect(signedIn.status).toBe(200);
  return signedIn.cookie;
});

const LogPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      action: Schema.String,
      operatorUserId: Schema.NullOr(Schema.String),
      operatorEmail: Schema.String,
      outcome: Schema.String,
    }),
  ),
});

test(
  "a disabled account's passkey gives no session",
  Effect.gen(function* () {
    const { webUrl, adminUrl } = yield* ready;
    const owner = yield* withPasskey(people.disabled);
    const operator = yield* operatorCookie;

    const disabled = yield* send(
      `${adminUrl}/v1/people/${owner.userId}/disable`,
      {
        headers: { cookie: operator, origin: adminUrl },
        json: { reason: "a test of passkeys" },
      },
    );
    const { answer } = yield* Effect.promise(() =>
      Authenticator.signIn(owner.authenticator, { origin: webUrl }),
    );

    expect(disabled.status).toBe(200);
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: "ACCOUNT_DISABLED" });
    expect(Authenticator.setsSession(answer)).toBe(false);
  }),
  timeout,
);

test(
  "an operator signs in to the control plane with a passkey, and the log says so",
  Effect.gen(function* () {
    const { adminUrl } = yield* ready;
    yield* operatorCookie;
    const operator = yield* withPasskey(people.operator, "Operator's key");

    const { challenge, answer } = yield* Effect.promise(() =>
      Authenticator.signIn(operator.authenticator, { origin: adminUrl }),
    );
    const whoami = yield* send(`${adminUrl}/v1/operator`, {
      headers: { cookie: answer.cookie },
    });
    const log = yield* send(
      `${adminUrl}/v1/log?limit=1&operator=${encodeURIComponent(people.operator)}`,
      { headers: { cookie: answer.cookie } },
    );
    const page = yield* Schema.decodeUnknownEffect(LogPage)(log.body);

    expect(challenge.status).toBe(200);
    expect(answer.status).toBe(200);
    expect(Authenticator.setsSession(answer)).toBe(true);
    expect(whoami.status).toBe(200);
    expect(whoami.body).toMatchObject({ email: people.operator });
    expect(page.items[0]).toEqual({
      action: "operator.passkey-sign-in",
      operatorUserId: operator.userId,
      operatorEmail: people.operator,
      outcome: "succeeded",
    });
  }),
  timeout,
);

const PersonDetail = Schema.Struct({
  sessions: Schema.Array(Schema.Struct({ createdAt: Schema.String })),
});

test(
  "anyone else's passkey gets no cookie on the control plane, and the session it made is gone",
  Effect.gen(function* () {
    const { adminUrl } = yield* ready;
    const operator = yield* operatorCookie;
    const tenant = yield* withPasskey(people.owner, "Second key");
    const sessions = Effect.gen(function* () {
      const answer = yield* send(`${adminUrl}/v1/people/${tenant.userId}`, {
        headers: { cookie: operator },
      });
      return (yield* Schema.decodeUnknownEffect(PersonDetail)(answer.body))
        .sessions.length;
    });
    // A passkey the control plane could not verify, for comparison.
    const spoiled = yield* Effect.promise(() =>
      Authenticator.signIn(tenant.authenticator, {
        origin: adminUrl,
        spoil: { signature: true },
      }),
    );
    const before = yield* sessions;

    const { answer } = yield* Effect.promise(() =>
      Authenticator.signIn(tenant.authenticator, { origin: adminUrl }),
    );
    const after = yield* sessions;

    expect(answer.status).toBe(spoiled.answer.status);
    expect(answer.body).toEqual(spoiled.answer.body);
    // Which the control plane's way in says as "That passkey did not work"
    // (`apps/web/test/admin/Passkeys.test.ts`).
    expect(answer).toMatchObject({
      status: 401,
      body: { code: "AUTHENTICATION_FAILED" },
    });
    expect(Authenticator.setsSession(answer)).toBe(false);
    expect(after).toBe(before);
  }),
  timeout,
);

test(
  "the control plane passes on a passkey sign-in and nothing else of passkeys",
  Effect.gen(function* () {
    const { adminUrl } = yield* ready;
    const operator = yield* operatorCookie;
    const headers = { cookie: operator, origin: adminUrl };

    const unknown = yield* send(`${adminUrl}/api/auth/no-such-path`, {
      headers,
      json: {},
    });
    const others = [
      yield* send(`${adminUrl}/api/auth/passkey/generate-register-options`, {
        headers,
      }),
      yield* send(`${adminUrl}/api/auth/passkey/verify-registration`, {
        headers,
        json: { response: {} },
      }),
      yield* send(`${adminUrl}/api/auth/passkey/list-user-passkeys`, {
        headers,
      }),
      yield* send(`${adminUrl}/api/auth/passkey/update-passkey`, {
        headers,
        json: { id: "x", name: "y" },
      }),
      yield* send(`${adminUrl}/api/auth/passkey/delete-passkey`, {
        headers,
        json: { id: "x" },
      }),
    ];
    // The answer, from another site, is refused as any change from one is.
    const crossSite = yield* send(
      `${adminUrl}/api/auth/passkey/verify-authentication`,
      { headers: { origin: "https://elsewhere.example" }, json: {} },
    );

    expect(unknown.status).toBe(404);
    expect(others.map((answer) => answer.status)).toEqual(
      others.map(() => unknown.status),
    );
    expect(crossSite.status).toBe(403);
  }),
  timeout,
);

test(
  "the passkey paths are limited per client address",
  Effect.gen(function* () {
    const { webUrl } = yield* ready;
    const from = { "cf-connecting-ip": "203.0.113.77", origin: webUrl };
    const limits: ReadonlyArray<readonly [string, string, number]> = [
      ["GET", "/passkey/generate-authenticate-options", 10],
      ["POST", "/passkey/verify-authentication", 5],
      ["GET", "/passkey/generate-register-options", 5],
      ["POST", "/passkey/verify-registration", 5],
      ["POST", "/passkey/update-passkey", 10],
      ["POST", "/passkey/delete-passkey", 10],
    ];

    for (const [method, path, max] of limits) {
      const statuses: Array<number> = [];
      for (let i = 0; i <= max; i++) {
        const answer = yield* send(`${webUrl}/api/auth${path}`, {
          method,
          headers: from,
          ...(method === "POST" ? { json: { id: "x", name: "y" } } : {}),
        });
        statuses.push(answer.status);
      }
      const unsaid = yield* send(`${webUrl}/api/auth${path}`, {
        method,
        headers: { origin: webUrl },
        ...(method === "POST" ? { json: { id: "x", name: "y" } } : {}),
      });

      expect({ path, statuses: statuses.slice(0, max) }).not.toMatchObject({
        statuses: expect.arrayContaining([429]),
      });
      expect({ path, last: statuses[max] }).toEqual({ path, last: 429 });
      expect(unsaid.status).not.toBe(429);
    }
  }),
  timeout,
);
