/**
 * Invitations on a stack that sends mail (`DURABLEHOOKS_MAIL_FROM` set),
 * through the API's own endpoints and the typed client the dashboard uses,
 * with the mail read back from where the local simulator stores it
 * (`Mailbox.ts`), and the control plane's mail to an address an operator
 * lets sign up.
 *
 * Sign-up is closed here but for the owners on the deployment's list and
 * the operator: everyone else gets in by being invited. An invited address
 * signs up, confirms with its code, accepts, and is a member with the role
 * it was given; once its invitation is revoked or past its time, the same
 * address cannot sign up, and one that has an account reads it as revoked
 * and cannot accept it. Nobody but the invited account learns anything
 * from an invitation's identifier. A member may not invite; an admin may
 * not make an owner, nor replace, send again or revoke an owner's pending
 * invitation; inviting again replaces. No address is mailed more
 * than three invitations an hour, and that never holds back its code. One
 * client is limited in how many it sends a minute.
 *
 * Time is moved where it is kept, as `accounts-mail.test.ts` does: an
 * invitation's expiry is written into the past in the stage's control
 * database file.
 */
import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { InvitationId } from "@durablehooks/tenancy/domain/Invitation";
import type { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as StageFiles from "../support/StageFiles.ts";
import * as Mailbox from "./Mailbox.ts";
import * as Lanes from "./Lanes.ts";
import * as Stack from "./Stack.ts";

/** Addresses no other file or run used, so no mail but this file's names them. */
const address = (who: string) => Lanes.person("invitations", who);
const operatorEmail = address("operator");
/** The few the deployment's list lets sign up: one owner per test. */
const owners = {
  joins: address("owner-joins"),
  guessed: address("owner-guessed"),
  stranger: address("stranger"),
  roles: address("owner-roles"),
  ends: address("owner-ends"),
  revokes: address("owner-revokes"),
  limited: address("owner-limited"),
  client: address("owner-client"),
};

// Sign-in on and mail sent.
const { test, stack } = Stack.make({
  operators: [operatorEmail],
  signUp: Object.values(owners),
});
const { timeout } = Stack;

const password = "correct horse battery staple";

interface Sent {
  readonly status: number;
  readonly text: string;
  readonly cookie: string;
  readonly body: Record<string, unknown> | null;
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
    const text = await response.text();
    return {
      status: response.status,
      text,
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; "),
      body: text === "" ? null : (JSON.parse(text) as Record<string, unknown>),
    };
  });

/** Calls one of the sign-in system's own endpoints on an origin. */
const auth = (origin: string, path: string, body: Record<string, string>) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    return yield* send(`${origin}/api/auth${path}`, {
      headers: { origin },
      json: body,
    });
  });

const signUp = (email: string) =>
  Effect.flatMap(stack, ({ apiUrl }) =>
    auth(apiUrl, "/sign-up/email", {
      name: email.split("@")[0]!,
      email,
      password,
    }),
  );

const Signed = Schema.Struct({ token: Schema.String });

/**
 * Signs up with `email` (which something must allow), and confirms it with
 * the code it is mailed: its bearer token.
 */
const confirmed = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const signedUp = yield* signUp(email);
    expect(signedUp.status).toBe(200);
    const verified = yield* auth(apiUrl, "/email-otp/verify-email", {
      email,
      otp: Mailbox.newest(email, "verification").code,
      password,
    });
    expect(verified.status).toBe(200);
    return Schema.decodeUnknownSync(Signed)(verified.body).token;
  });

/** Signs in a confirmed account with its password: its bearer token. */
const signedIn = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const answer = yield* auth(apiUrl, "/sign-in/email", { email, password });
    expect(answer.status).toBe(200);
    return Schema.decodeUnknownSync(Signed)(answer.body).token;
  });

/** Signs up an invited address, confirms it, and accepts its invitation. */
const joins = (email: string, invitationId: InvitationId) =>
  Effect.gen(function* () {
    const api = yield* apiAs(yield* confirmed(email));
    yield* api.invitations.accept({ params: { invitationId } });
    return api;
  });

/** The typed client, as someone holding this bearer token, from `from`. */
const apiAs = (token: string, from?: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    return yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest((request) =>
        HttpClientRequest.setHeaders(
          HttpClientRequest.bearerToken(request, token),
          from === undefined ? {} : { "cf-connecting-ip": from },
        ),
      ),
    });
  });

/** An owner with a workspace of their own: their client and the workspace. */
const ownerWithWorkspace = (email: string, name: string) =>
  Effect.gen(function* () {
    const api = yield* apiAs(yield* confirmed(email));
    const workspace = yield* api.workspaces.create({ payload: { name } });
    return { api, workspaceId: workspace.id };
  });

const invite = (
  api: Effect.Success<ReturnType<typeof apiAs>>,
  workspaceId: WorkspaceId,
  email: string,
  role: "owner" | "admin" | "member",
) =>
  api.invitations.invite({
    params: { workspaceId },
    payload: { email, role },
  });

/** How a refusal was answered: its tag, or `ok`. */
const outcome = <A, E extends { readonly _tag: string }, R>(
  call: Effect.Effect<A, E, R>,
) =>
  call.pipe(
    Effect.map(() => "ok"),
    Effect.catch((error) => Effect.succeed(error._tag)),
  );

/**
 * Runs a statement on the stage's local control database, the file the
 * simulator keeps it in, and says how many rows it changed.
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

/** Makes an invitation past its time, as if 7 days had gone. */
const expire = (id: string) =>
  inControlDatabase(
    `update "invitation" set "expiresAt" = ? where "id" = ?`,
    new Date(Date.now() - 60_000).toISOString(),
    id,
  );

test(
  "an invited address that nothing else allows signs up, confirms, accepts, and is a member with the role it was given",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const { api, workspaceId } = yield* ownerWithWorkspace(
      owners.joins,
      "Acme",
    );
    const nia = address("nia");

    const before = yield* api.invitations.pending({ params: { workspaceId } });
    const sent = yield* invite(api, workspaceId, nia, "admin");
    const mail = Mailbox.newest(nia, "invitation");
    const asNia = yield* apiAs(yield* confirmed(nia));
    const read = yield* asNia.invitations.read({
      params: { invitationId: sent.invitation.id },
    });
    const accepted = yield* asNia.invitations.accept({
      params: { invitationId: sent.invitation.id },
    });
    const members = yield* asNia.workspaces.members({
      params: { workspaceId },
    });
    const again = yield* outcome(
      asNia.invitations.accept({
        params: { invitationId: sent.invitation.id },
      }),
    );
    const after = yield* api.invitations.pending({ params: { workspaceId } });

    expect(before).toEqual([]);
    expect(sent.mail).toBe("sent");
    expect(sent.invitation.email).toBe(nia);
    expect(mail.link).toBe(
      `${webUrl.replace(/\/+$/, "")}/app/invitations/${sent.invitation.id}?email=${encodeURIComponent(nia)}`,
    );
    expect(mail.text).toContain("to join Acme on Durablehooks as an admin.");
    expect(read.state).toBe("pending");
    expect(read.workspace).toEqual({ id: workspaceId, name: "Acme" });
    expect(read.role).toBe("admin");
    expect(accepted.workspace.id).toBe(workspaceId);
    expect(accepted.role).toBe("admin");
    expect(members.map(({ email, role }) => ({ email, role }))).toEqual([
      { email: owners.joins, role: "owner" },
      { email: nia, role: "admin" },
    ]);
    expect(again).toBe("InvitationNotPending");
    expect(after).toEqual([]);
  }),
  timeout,
);

test(
  "someone else, or nobody, learns nothing from an invitation's identifier",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, workspaceId } = yield* ownerWithWorkspace(
      owners.guessed,
      "Globex",
    );
    const sent = yield* invite(api, workspaceId, address("ken"), "member");
    const real = sent.invitation.id;
    const made = InvitationId.make("NoSuchInvitationAtAll00000000000");
    const stranger = `Bearer ${yield* confirmed(owners.stranger)}`;
    const inviter = `Bearer ${yield* signedIn(owners.guessed)}`;
    const ask = (
      path: string,
      authorization?: string,
      method: "GET" | "POST" = "GET",
    ) =>
      Effect.map(
        send(`${apiUrl}/v1/invitations/${path}`, {
          method,
          headers: authorization === undefined ? {} : { authorization },
        }),
        ({ status, text }) => ({ status, text }),
      );

    const answers = {
      stranger: yield* ask(real, stranger),
      strangerMade: yield* ask(made, stranger),
      inviter: yield* ask(real, inviter),
      nobody: yield* ask(real),
      nobodyMade: yield* ask(made),
      strangerAccepts: yield* ask(`${real}/accept`, stranger, "POST"),
      strangerAcceptsMade: yield* ask(`${made}/accept`, stranger, "POST"),
      strangerDeclines: yield* ask(`${real}/decline`, stranger, "POST"),
      nobodyAccepts: yield* ask(`${real}/accept`, undefined, "POST"),
      nobodyAcceptsMade: yield* ask(`${made}/accept`, undefined, "POST"),
    };
    const stillPending = yield* api.invitations.pending({
      params: { workspaceId },
    });

    expect(answers.stranger.status).toBe(404);
    expect(answers.stranger).toEqual(answers.strangerMade);
    expect(answers.inviter).toEqual(answers.strangerMade);
    expect(answers.stranger.text).not.toContain("Globex");
    expect(answers.nobody.status).toBe(401);
    expect(answers.nobody).toEqual(answers.nobodyMade);
    expect(answers.strangerAccepts.status).toBe(404);
    expect(answers.strangerAccepts).toEqual(answers.strangerAcceptsMade);
    expect(answers.strangerDeclines.status).toBe(404);
    expect(answers.nobodyAccepts).toEqual(answers.nobodyAcceptsMade);
    expect(stillPending.map(({ id }) => id)).toEqual([real]);
  }),
  timeout,
);

test(
  "a member may not invite, an admin may not make an owner, and inviting again replaces",
  Effect.gen(function* () {
    const { api, workspaceId } = yield* ownerWithWorkspace(
      owners.roles,
      "Initech",
    );
    const mo = address("mo");
    const ad = address("ad");
    const asMo = yield* joins(
      mo,
      (yield* invite(api, workspaceId, mo, "member")).invitation.id,
    );
    const asAd = yield* joins(
      ad,
      (yield* invite(api, workspaceId, ad, "admin")).invitation.id,
    );
    const twice = address("twice");

    const byMember = yield* outcome(invite(asMo, workspaceId, twice, "member"));
    const memberLists = yield* outcome(
      asMo.invitations.pending({ params: { workspaceId } }),
    );
    const ownerByAdmin = yield* outcome(
      invite(asAd, workspaceId, twice, "owner"),
    );
    const first = yield* invite(asAd, workspaceId, twice, "member");
    const second = yield* invite(api, workspaceId, twice, "admin");
    const pending = yield* asAd.invitations.pending({
      params: { workspaceId },
    });
    const member = yield* outcome(invite(api, workspaceId, mo, "admin"));
    const links = Mailbox.to(twice).map((mail) => mail.link);

    expect(byMember).toBe("Forbidden");
    expect(memberLists).toBe("Forbidden");
    expect(ownerByAdmin).toBe("Forbidden");
    expect(second.invitation.id).not.toBe(first.invitation.id);
    expect(pending.map(({ id, email, role }) => ({ id, email, role }))).toEqual(
      [{ id: second.invitation.id, email: twice, role: "admin" }],
    );
    expect(member).toBe("AlreadyMember");
    // An address ours takes and the sign-in system does not: a 400 that
    // names the field, never a 500.
    expect(
      yield* outcome(
        invite(
          api,
          workspaceId,
          `typo-${crypto.randomUUID().slice(0, 8)}@example..test`,
          "member",
        ),
      ),
    ).toBe("AddressNotInvitable");
    expect(links).toHaveLength(2);
    expect(links[1]).toContain(second.invitation.id);

    // A pending owner's invitation is the owner's to replace, send again
    // or revoke: the admin is refused each, and it stands as it was.
    const boss = address("boss");
    const owner = yield* invite(api, workspaceId, boss, "owner");
    const id = owner.invitation.id;
    const over = yield* outcome(invite(asAd, workspaceId, boss, "member"));
    const again = yield* outcome(
      asAd.invitations.sendAgain({
        params: { workspaceId, invitationId: id },
      }),
    );
    const revoked = yield* outcome(
      asAd.invitations.revoke({ params: { workspaceId, invitationId: id } }),
    );
    const standing = (yield* api.invitations.pending({
      params: { workspaceId },
    })).filter((invitation) => invitation.email === boss);

    expect([over, again, revoked]).toEqual([
      "Forbidden",
      "InvitationNotFound",
      "InvitationNotFound",
    ]);
    expect(standing).toEqual([owner.invitation]);
    expect(Mailbox.to(boss)).toHaveLength(1);
  }),
  timeout,
);

test(
  "an address cannot sign up once its invitation is revoked or past its time",
  Effect.gen(function* () {
    const { api, workspaceId } = yield* ownerWithWorkspace(
      owners.ends,
      "Hooli",
    );
    const revoked = address("revoked");
    const expired = address("expired");

    const toRevoke = yield* invite(api, workspaceId, revoked, "member");
    yield* api.invitations.revoke({
      params: { workspaceId, invitationId: toRevoke.invitation.id },
    });
    const revokedAgain = yield* outcome(
      api.invitations.revoke({
        params: { workspaceId, invitationId: toRevoke.invitation.id },
      }),
    );
    const toExpire = yield* invite(api, workspaceId, expired, "member");
    expire(toExpire.invitation.id);
    const pending = yield* api.invitations.pending({ params: { workspaceId } });
    const sendAgain = yield* outcome(
      api.invitations.sendAgain({
        params: { workspaceId, invitationId: toExpire.invitation.id },
      }),
    );

    expect((yield* signUp(revoked)).status).toBe(403);
    expect((yield* signUp(expired)).status).toBe(403);
    expect(Mailbox.to(revoked).filter((mail) => mail.code !== "")).toEqual([]);
    expect(revokedAgain).toBe("InvitationNotFound");
    expect(pending).toEqual([]);
    expect(sendAgain).toBe("InvitationNotFound");
  }),
  timeout,
);

test(
  "an invitation revoked is read by its person as revoked, cannot be accepted, and is gone from pending",
  Effect.gen(function* () {
    const { api, workspaceId } = yield* ownerWithWorkspace(
      owners.revokes,
      "Initech",
    );
    const kai = address("kai");
    const sent = yield* invite(api, workspaceId, kai, "member");
    // An account already, made while it was invited, so its person can
    // read the invitation once it is revoked.
    const asKai = yield* apiAs(yield* confirmed(kai));

    yield* api.invitations.revoke({
      params: { workspaceId, invitationId: sent.invitation.id },
    });
    const read = yield* asKai.invitations.read({
      params: { invitationId: sent.invitation.id },
    });
    const accepted = yield* asKai.invitations
      .accept({ params: { invitationId: sent.invitation.id } })
      .pipe(Effect.flip);
    const pending = yield* api.invitations.pending({ params: { workspaceId } });
    const workspaces = yield* asKai.workspaces.list();

    // Said as revoked (the dashboard's "This invitation was revoked").
    expect(read.state).toBe("canceled");
    expect(accepted).toMatchObject({
      _tag: "InvitationNotPending",
      state: "canceled",
    });
    expect(pending).toEqual([]);
    expect(workspaces.map(({ id }) => id)).not.toContain(workspaceId);
  }),
  timeout,
);

test(
  "an address is mailed three invitations an hour, and that never holds back its code",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, workspaceId } = yield* ownerWithWorkspace(
      owners.limited,
      "Umbrella",
    );
    const lim = address("lim");

    yield* invite(api, workspaceId, lim, "member");
    const second = yield* invite(api, workspaceId, lim, "member");
    const third = yield* api.invitations.sendAgain({
      params: { workspaceId, invitationId: second.invitation.id },
    });
    const fourth = yield* invite(api, workspaceId, lim, "admin").pipe(
      Effect.flip,
    );
    const pending = yield* api.invitations.pending({ params: { workspaceId } });
    const invitations = Mailbox.to(lim).filter(
      (mail) => mail.kind === "invitation",
    );
    const signedUp = yield* signUp(lim);
    const code = Mailbox.newest(lim, "verification").code;
    const verified = yield* auth(apiUrl, "/email-otp/verify-email", {
      email: lim,
      otp: code,
      password,
    });

    expect(third.invitation.id).toBe(second.invitation.id);
    // Sent again, it works for 7 days from then, written on its own row.
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    const left =
      DateTime.toEpochMillis(third.invitation.expiresAt) - Date.now();
    expect(left).toBeGreaterThan(sevenDays - 60_000);
    expect(left).toBeLessThanOrEqual(sevenDays);
    expect(
      DateTime.toEpochMillis(third.invitation.expiresAt),
    ).toBeGreaterThanOrEqual(
      DateTime.toEpochMillis(second.invitation.expiresAt),
    );
    expect(fourth._tag).toBe("InvitedRecently");
    expect(fourth.message).toBe(
      "This address was invited recently. Try again in an hour.",
    );
    expect(pending.map(({ id, role }) => ({ id, role }))).toEqual([
      { id: second.invitation.id, role: "member" },
    ]);
    expect(invitations).toHaveLength(3);
    expect(signedUp.status).toBe(200);
    expect(code).toMatch(/^\d{6}$/);
    expect(verified.status).toBe(200);
  }),
  timeout,
);

test(
  "one client may send ten invitations a minute, and an address not said is not counted",
  Effect.gen(function* () {
    const token = yield* confirmed(owners.client);
    const fromHere = yield* apiAs(token, "203.0.113.9");
    const fromElsewhere = yield* apiAs(token, "198.51.100.20");
    const { workspaceId } = yield* fromHere.workspaces
      .create({
        payload: { name: "Soylent" },
      })
      .pipe(Effect.map((workspace) => ({ workspaceId: workspace.id })));

    const answers = [];
    for (let i = 0; i < 11; i++) {
      answers.push(
        yield* outcome(
          invite(fromHere, workspaceId, address(`client-${i}`), "member"),
        ),
      );
    }
    const elsewhere = yield* outcome(
      invite(fromElsewhere, workspaceId, address("client-elsewhere"), "member"),
    );

    expect(answers.slice(0, 10)).toEqual(
      Array.from({ length: 10 }, () => "ok"),
    );
    expect(answers[10]).toBe("TooManyRequests");
    expect(elsewhere).toBe("ok");
  }),
  timeout,
);

const LogPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      action: Schema.String,
      target: Schema.NullOr(
        Schema.Struct({ kind: Schema.String, id: Schema.String }),
      ),
      outcome: Schema.String,
    }),
  ),
});

test(
  "an operator letting an address sign up mails it the dashboard's sign-up, and can send it again, in the log",
  Effect.gen(function* () {
    const { adminUrl, webUrl } = yield* stack;
    yield* confirmed(operatorEmail);
    yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
    const signedIn = yield* auth(adminUrl, "/sign-in/email", {
      email: operatorEmail,
      password,
    });
    const admin = (path: string, json?: object) =>
      send(`${adminUrl}${path}`, {
        headers: { cookie: signedIn.cookie, origin: adminUrl },
        ...(json === undefined ? {} : { json }),
      });
    const su = address("su");

    const mailing = yield* admin("/v1/sign-up/mail");
    const allowed = yield* admin("/v1/sign-up/addresses", { email: su });
    const mail = Mailbox.newest(su, "sign-up");
    const again = yield* admin("/v1/sign-up/addresses/invite", { email: su });
    const unknown = yield* admin("/v1/sign-up/addresses/invite", {
      email: address("nobody"),
    });
    const log = Schema.decodeUnknownSync(LogPage)(
      (yield* admin("/v1/log?limit=100")).body,
    ).items.filter((entry) => entry.target?.id === su);

    expect(signedIn.status).toBe(200);
    expect(mailing.body).toEqual({ mail: true, open: false });
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({ email: su, mail: "sent" });
    expect(mail.link).toBe(
      `${webUrl.replace(/\/+$/, "")}/app/sign-up?email=${encodeURIComponent(su)}`,
    );
    expect(again.status).toBe(204);
    expect(Mailbox.to(su).filter((m) => m.kind === "sign-up")).toHaveLength(2);
    expect(unknown.status).toBe(404);
    expect(log.map(({ action, outcome }) => ({ action, outcome }))).toEqual([
      { action: "sign-up.invite-again", outcome: "succeeded" },
      { action: "sign-up.invite", outcome: "succeeded" },
      { action: "sign-up.allow", outcome: "succeeded" },
    ]);
    expect((yield* signUp(su)).status).toBe(200);
  }),
  timeout,
);
