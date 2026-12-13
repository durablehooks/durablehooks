/**
 * Accounts on a stack that sends mail (`DURABLEHOOKS_MAIL_FROM` set), as
 * the sign-in system's own endpoints answer them, with the mail read back
 * from where the local `send_email` simulator stores it (`Mailbox.ts`).
 *
 * An address must be confirmed with a code before its account has a
 * session; a code is void after three wrong tries and refused once it has
 * expired; signing in unconfirmed sends a code again, but never more than
 * one a minute to an address; a code is tried at most fifteen times an
 * hour for an address, across every code it was sent and from any number
 * of client addresses; a reset by code changes the password and
 * ends every session, and asking for one says the same for an address
 * with no account. The password an address's account ends up with is the
 * one given with its code, by whoever proves the mailbox, never one a
 * sign-up for someone else's address chose. Signing in is limited per
 * client address, which a test says by sending `cf-connecting-ip` itself.
 *
 * Two things here cannot wait as long as they take: a code works for 10
 * minutes, and an address is sent one a minute. The stack runs on the real
 * clock, in another process, so time is moved where it is kept instead:
 * the test writes to the local control database's file, setting a code's
 * expiry, or the last time an address was sent one, into the past.
 */
import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as StageFiles from "../support/StageFiles.ts";
import * as Authenticator from "./Authenticator.ts";
import * as Mailbox from "./Mailbox.ts";
import * as Lanes from "./Lanes.ts";
import * as Stack from "./Stack.ts";

// Sign-in on and mail sent, a minute between two codes to an address, as
// deployed: this file is where the stack is seen keeping it, where every
// file of another lane mails a code however soon after the last
// (`Lanes.defaults`).

/** Addresses no other file or run used, so no mail but this file's names them. */
const address = (who: string) => Lanes.person("accounts-mail", who);
const people = {
  confirms: address("confirms"),
  guesses: address("guesses"),
  tries: address("tries"),
  taken: address("taken"),
  chooses: address("chooses"),
  waits: address("waits"),
  resends: address("resends"),
  resets: address("resets"),
  limited: address("limited"),
  passkey: address("passkey"),
  refused: address("not-allowed"),
};

const { test, stack } = Stack.make({
  signUp: Object.entries(people)
    .filter(([who]) => who !== "refused")
    .map(([, email]) => email),
});
const { timeout } = Stack;

const password = "correct horse battery staple";

// This file has one deployment. Wait for it once, even when running a
// single test, instead of doubling every sequence of sign-in requests.
const ready = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      const { apiUrl } = yield* stack;
      yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
      return apiUrl;
    }),
  ),
);

/** Calls one of the sign-in system's own endpoints. */
const auth = (
  path: string,
  body: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  Effect.gen(function* () {
    const apiUrl = yield* ready;
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`${apiUrl}/api/auth${path}`).pipe(
        HttpClientRequest.setHeaders({ origin: apiUrl, ...headers }),
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    );
    const text = yield* response.text;
    return {
      status: response.status,
      headers: response.headers,
      text,
      body: text === "" ? null : (JSON.parse(text) as Record<string, unknown>),
    };
  });

const signUp = (email: string) =>
  auth("/sign-up/email", { name: email, email, password });
const signIn = (
  email: string,
  secret = password,
  headers: Record<string, string> = {},
) => auth("/sign-in/email", { email, password: secret }, headers);
/** Enters the code mailed to `email`, with the password it is to have. */
const verify = (email: string, otp: string, secret = password) =>
  auth("/email-otp/verify-email", { email, otp, password: secret });

const Signed = Schema.Struct({ token: Schema.String });
const tokenOf = (body: unknown) => Schema.decodeUnknownSync(Signed)(body).token;

/** Who the API says a bearer token stands for, or how it refuses. */
const whoami = (token: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const api = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(token),
      ),
    });
    return yield* api.session.whoami().pipe(
      Effect.map((who) => who._tag),
      Effect.catchTag("Unauthorized", (refused) =>
        Effect.succeed(refused._tag),
      ),
    );
  });

/** A code that is not this one. */
const wrong = (code: string) =>
  String((Number(code) + 1) % 1_000_000).padStart(6, "0");

/**
 * Runs a statement on the stage's local control database, the file the
 * simulator keeps it in, and says how many rows it changed. The stage has
 * two databases (the control database and the ledger); only the control
 * database has the tables asked for.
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
  return changed;
};

/** Makes the code that confirms `email` expired, as if 10 minutes had gone. */
const expireCode = (email: string) =>
  inControlDatabase(
    `update "verification" set "expiresAt" = ? where "identifier" = ?`,
    new Date(Date.now() - 60_000).toISOString(),
    `email-verification-otp-${email}`,
  );

/** Moves the last code sent to `email` more than a minute into the past. */
const aMinutePasses = (email: string) =>
  inControlDatabase(
    `update "code_mails" set "sent_at" = "sent_at" - 61000 where "address" = ?`,
    email,
  );

test(
  "how to sign in says this stack sends mail, and offers passkeys on localhost",
  Effect.gen(function* () {
    const apiUrl = yield* ready;
    const nobody = yield* HttpApiClient.make(Api, { baseUrl: apiUrl });

    expect({ ...(yield* nobody.signIn.methods()) }).toEqual({
      mail: true,
      passkeys: true,
      closure: true,
    });
  }),
  timeout,
);

test(
  "signing up gives no session until the code mailed to the address is entered",
  Effect.gen(function* () {
    const email = people.confirms;

    const signedUp = yield* signUp(email);
    const before = yield* signIn(email);
    const [mail, ...more] = Mailbox.to(email);
    const confirmed = yield* verify(email, mail?.code ?? "");
    const after = yield* signIn(email);

    expect(signedUp.status).toBe(200);
    expect(signedUp.body?.["token"]).toBeNull();
    expect(before.status).toBe(403);
    expect(before.body?.["code"]).toBe("EMAIL_NOT_VERIFIED");
    // Signing in unconfirmed within the minute sends nothing more.
    expect(more).toEqual([]);
    expect(mail?.kind).toBe("verification");
    expect(mail?.text).toContain("Expires in 10 minutes.");
    expect(confirmed.status).toBe(200);
    expect(yield* whoami(tokenOf(confirmed.body))).toBe("SignedInUser");
    expect(after.status).toBe(200);
    expect(yield* whoami(tokenOf(after.body))).toBe("SignedInUser");
  }),
  timeout,
);

test(
  "the password an account has is the one given with its code, not one a sign-up for someone else's address chose",
  Effect.gen(function* () {
    const email = people.taken;
    const mine = "the mailbox owner's own password";

    // Someone else signs up first, with the address and a password of theirs.
    yield* signUp(email);
    // The mailbox's owner signs up too, answered as any sign-up is.
    const again = yield* auth("/sign-up/email", {
      name: email,
      email,
      password: mine,
    });
    const confirmed = yield* verify(email, Mailbox.newest(email).code, mine);

    expect([again.status, again.body?.["token"]]).toEqual([200, null]);
    expect(confirmed.status).toBe(200);
    // The first sign-up's password no longer signs in; the owner's does.
    expect((yield* signIn(email)).status).toBe(401);
    expect((yield* signIn(email, mine)).status).toBe(200);
  }),
  timeout,
);

test(
  "a code is entered with the password the account is to have, refused alike without one",
  Effect.gen(function* () {
    const email = people.chooses;
    const nobody = address("nobody-chooses");
    yield* signUp(email);
    const { code } = Mailbox.newest(email);

    const without = yield* auth("/email-otp/verify-email", {
      email,
      otp: code,
    });
    const withoutNobody = yield* auth("/email-otp/verify-email", {
      email: nobody,
      otp: code,
    });
    const short = yield* verify(email, code, "short");
    const chosen = "another password, chosen at the code";
    const confirmed = yield* verify(email, code, chosen);

    expect([without.status, without.body?.["code"]]).toEqual([
      400,
      "PASSWORD_REQUIRED",
    ]);
    expect([withoutNobody.status, withoutNobody.text]).toEqual([
      without.status,
      without.text,
    ]);
    expect([short.status, short.body?.["code"]]).toEqual([
      400,
      "PASSWORD_TOO_SHORT",
    ]);
    // Neither took one of the code's tries: the code still works.
    expect(confirmed.status).toBe(200);
    expect((yield* signIn(email)).status).toBe(401);
    expect((yield* signIn(email, chosen)).status).toBe(200);
  }),
  timeout,
);

test(
  "a sign-up for an address that may not sign up is refused, and mailed nothing",
  Effect.gen(function* () {
    const refused = yield* signUp(people.refused);

    expect(refused.status).toBe(403);
    // The server's own words, which the way in shows as they are.
    expect(refused.body).toMatchObject({ message: "Sign-up is closed." });
    expect(Mailbox.to(people.refused)).toEqual([]);
  }),
  timeout,
);

test(
  "three wrong tries void a code, the right one included",
  Effect.gen(function* () {
    const email = people.guesses;
    yield* signUp(email);
    const { code } = Mailbox.newest(email);

    const guesses = [];
    for (let i = 0; i < 3; i++) {
      guesses.push(yield* verify(email, wrong(code)));
    }
    const right = yield* verify(email, code);

    expect(
      guesses.map((guess) => [guess.status, guess.body?.["code"]]),
    ).toEqual([
      [400, "INVALID_OTP"],
      [400, "INVALID_OTP"],
      [400, "INVALID_OTP"],
    ]);
    expect([right.status, right.body?.["code"]]).toEqual([
      403,
      "TOO_MANY_ATTEMPTS",
    ]);
    expect((yield* signIn(email)).status).toBe(403);
  }),
  timeout,
);

// Distinct client addresses keep the per-client limit out of both cases.
const codeAttempts = (email: string, firstClient: number) => {
  let client = firstClient;
  const from = () => ({ "cf-connecting-ip": `198.51.100.${client++}` });
  const tryCode = (otp: string) =>
    auth("/email-otp/verify-email", { email, otp, password }, from());
  return { from, tryCode };
};

test(
  "a code is tried fifteen times an hour for an address, across codes and client addresses",
  Effect.gen(function* () {
    const email = people.tries;
    const { from, tryCode } = codeAttempts(email, 10);
    const askAgain = () =>
      auth(
        "/email-otp/send-verification-otp",
        { email, type: "email-verification" },
        from(),
      );

    yield* signUp(email);
    const { code } = Mailbox.newest(email);
    // Fourteen wrong tries over five codes: after each code's third, asking
    // again makes a new code with new tries, though its mail is held
    // within the minute.
    const wrongTries = [];
    for (let i = 0; i < 14; i++) {
      if (i > 0 && i % 3 === 0) {
        expect((yield* askAgain()).status).toBe(200);
      }
      wrongTries.push(yield* tryCode(wrong(code)));
    }
    const mailedWhileGuessing = Mailbox.to(email).length;
    // The fifteenth, with the code now mailed, is still allowed, and works.
    aMinutePasses(email);
    yield* askAgain();
    const right = yield* tryCode(Mailbox.newest(email).code);
    // The sixteenth is refused before any code is looked at, on every path
    // that checks one.
    const sixteenth = yield* tryCode("000000");
    const reset = yield* auth(
      "/email-otp/reset-password",
      { email, otp: "000000", password: "a new password, quite long" },
      from(),
    );

    expect(wrongTries.map((t) => t.status)).toEqual(Array(14).fill(400));
    expect(mailedWhileGuessing).toBe(1);
    expect(right.status).toBe(200);
    for (const refused of [sixteenth, reset]) {
      expect([refused.status, refused.body?.["code"]]).toEqual([
        429,
        "TOO_MANY_CODE_TRIES",
      ]);
      expect(Number(refused.headers["retry-after"])).toBeGreaterThan(3000);
    }
  }),
  timeout,
);

test(
  "an address with no account has the same fifteen tries and the same refusal",
  Effect.gen(function* () {
    const { tryCode } = codeAttempts(address("nobody-tried"), 50);
    for (let i = 0; i < 15; i++) {
      expect((yield* tryCode("000000")).status).toBe(400);
    }
    const refused = yield* tryCode("000000");
    expect([refused.status, refused.body?.["code"]]).toEqual([
      429,
      "TOO_MANY_CODE_TRIES",
    ]);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(3000);
  }),
  timeout,
);

test(
  "a text too long to be an address is refused before a code is checked",
  Effect.gen(function* () {
    const { tryCode } = codeAttempts(`${"a".repeat(400)}@example.test`, 70);
    const tooLong = yield* tryCode("000000");
    expect([tooLong.status, tooLong.body?.["code"]]).toEqual([
      400,
      "INVALID_EMAIL",
    ]);
  }),
  timeout,
);

test(
  "an expired code is refused",
  Effect.gen(function* () {
    const email = people.waits;
    yield* signUp(email);
    const { code } = Mailbox.newest(email);

    expireCode(email);
    const late = yield* verify(email, code);

    expect([late.status, late.body?.["code"]]).toEqual([400, "OTP_EXPIRED"]);
    expect((yield* signIn(email)).status).toBe(403);
  }),
  timeout,
);

test(
  "signing in unconfirmed sends the code again, but one mail a minute at most",
  Effect.gen(function* () {
    const email = people.resends;
    yield* signUp(email);
    const first = Mailbox.newest(email);

    // Within the minute: refused, as unconfirmed, and nothing is sent,
    // however the code is asked for.
    const soon = yield* signIn(email);
    const askedAgain = yield* auth("/email-otp/send-verification-otp", {
      email,
      type: "email-verification",
    });
    const withinTheMinute = Mailbox.to(email).length;

    aMinutePasses(email);
    const later = yield* signIn(email);
    // Signing up again, as someone whose first code never came would, is
    // answered as any sign-up is, and sends the code too.
    aMinutePasses(email);
    const again = yield* signUp(email);
    const mails = Mailbox.to(email);
    const confirmed = yield* verify(email, Mailbox.newest(email).code);

    expect(soon.body?.["code"]).toBe("EMAIL_NOT_VERIFIED");
    expect(askedAgain.status).toBe(200);
    expect(withinTheMinute).toBe(1);
    expect(later.body?.["code"]).toBe("EMAIL_NOT_VERIFIED");
    expect([again.status, again.body?.["token"]]).toEqual([200, null]);
    expect(mails.length).toBe(3);
    // Asking again while the code works sends the same code: the one in
    // the first mail was never voided by asking.
    expect(mails.map((mail) => mail.code)).toEqual([
      first.code,
      first.code,
      first.code,
    ]);
    expect(confirmed.status).toBe(200);
  }),
  timeout,
);

test(
  "a reset by code changes the password and ends every session, and asking says the same for an address with no account",
  Effect.gen(function* () {
    const email = people.resets;
    yield* signUp(email);
    const confirmed = yield* verify(email, Mailbox.newest(email).code);
    const signedIn = yield* signIn(email);
    const sessions = [tokenOf(confirmed.body), tokenOf(signedIn.body)];

    aMinutePasses(email);
    const asked = yield* auth("/email-otp/request-password-reset", { email });
    const unknown = yield* auth("/email-otp/request-password-reset", {
      email: address("nobody"),
    });
    const mail = Mailbox.newest(email);
    const reset = yield* auth("/email-otp/reset-password", {
      email,
      otp: mail.code,
      password: "a new password, quite long",
    });

    expect([asked.status, asked.text]).toEqual([unknown.status, unknown.text]);
    expect(asked.status).toBe(200);
    expect(Mailbox.to(address("nobody"))).toEqual([]);
    expect(mail.kind).toBe("reset");
    expect(reset.status).toBe(200);
    for (const token of sessions) {
      expect(yield* whoami(token)).toBe("Unauthorized");
    }
    expect((yield* signIn(email)).status).toBe(401);
    expect((yield* signIn(email, "a new password, quite long")).status).toBe(
      200,
    );
  }),
  timeout,
);

test(
  "signing in is limited per client address, and an address not said is not counted",
  Effect.gen(function* () {
    const email = people.limited;
    const from = (ip: string) => ({ "cf-connecting-ip": ip });

    const tries = [];
    for (let i = 0; i < 6; i++) {
      tries.push(yield* signIn(email, "wrong", from("203.0.113.7")));
    }
    // Counted only per address said, so these go at once: none of them
    // can be the sixth from 203.0.113.7.
    const [elsewhere, ...unsaid] = yield* Effect.all(
      [
        signIn(email, "wrong", from("198.51.100.4")),
        ...Array.from({ length: 6 }, () => signIn(email, "wrong")),
      ],
      { concurrency: "unbounded" },
    );
    const limited = tries[5];

    expect(tries.map((attempt) => attempt.status)).toEqual([
      401, 401, 401, 401, 401, 429,
    ]);
    expect(Number(limited?.headers["retry-after"])).toBeGreaterThan(0);
    expect(elsewhere?.status).toBe(401);
    expect(unsaid.map((attempt) => attempt.status)).toEqual([
      401, 401, 401, 401, 401, 401,
    ]);
  }),
  timeout,
);

test(
  "a passkey is added and used only by a confirmed address",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const email = people.passkey;
    yield* signUp(email);
    yield* verify(email, Mailbox.newest(email, "verification").code);
    const onWeb = yield* Effect.promise(() =>
      Authenticator.send(`${webUrl}/api/auth/sign-in/email`, {
        headers: { origin: webUrl },
        json: { email, password },
      }),
    );
    const authenticator = yield* Effect.promise(Authenticator.make);
    const { added } = yield* Effect.promise(() =>
      Authenticator.add(authenticator, {
        origin: webUrl,
        cookie: onWeb.cookie,
      }),
    );
    const confirmed = yield* Effect.promise(() =>
      Authenticator.signIn(authenticator, { origin: webUrl }),
    );

    // As an account made before there was mail would be: a session and a
    // passkey from then, and an address never confirmed.
    inControlDatabase(
      `update "user" set "emailVerified" = 0 where "email" = ?`,
      email,
    );
    const unconfirmed = yield* Effect.promise(() =>
      Authenticator.signIn(authenticator, { origin: webUrl }),
    );
    const another = yield* Effect.promise(async () =>
      Authenticator.add(await Authenticator.make(), {
        origin: webUrl,
        cookie: onWeb.cookie,
      }),
    );

    expect(onWeb.status).toBe(200);
    expect(added.status).toBe(200);
    expect(confirmed.answer.status).toBe(200);
    expect(unconfirmed.answer.status).toBe(403);
    expect(unconfirmed.answer.body).toMatchObject({
      code: "EMAIL_NOT_VERIFIED",
    });
    expect(Authenticator.setsSession(unconfirmed.answer)).toBe(false);
    expect(another.options.status).toBe(403);
    expect(another.options.body).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  }),
  timeout,
);
