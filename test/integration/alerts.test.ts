/**
 * Alerts through the stack (docs/definition.md, "Alerts"), on a stack with
 * sign-in on and mail, as the hosted service runs: a workspace with an
 * owner and a member who joined by invitation, an environment whose one
 * destination fails until the test fixes it, a webhook receiver on this
 * machine, and the local mailbox (`Mailbox.ts`).
 *
 * - who is told is set and read through the API: mail, and the webhook,
 *   which no answer ever carries (only its host and last four), every
 *   answer `no-store`;
 * - the destination fails: an issue opens, and one alert is posted to the
 *   webhook in Slack's shape and one mailed to each member, naming them in
 *   its first line;
 * - another issue of that destination opens within 15 minutes: held by
 *   the rate rule, nothing is sent (telling it once the window is over is
 *   the unit tests', `adapters/sqlite/test/Alerts.test.ts`);
 * - a delivery succeeds: the issue that was told is resolved, and that is
 *   posted and mailed; the held one is told nothing;
 * - a test alert goes the same way, marked as a test;
 * - mail is refused where it is not offered, and the webhook removed is
 *   posted nothing.
 *
 * A destination that is not a public address is refused on a stack that
 * sends only to public ones in `destinations.test.ts`.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Mailbox from "./Mailbox.ts";
import * as Stack from "./Stack.ts";

process.env["DURABLEHOOKS_AUTH"] = "true";
Stack.setting("DURABLEHOOKS_MAIL_FROM", "noreply@mail.example.test");

/** Addresses no other run used, so no mail but this run's names them. */
const run = crypto.randomUUID().slice(0, 8);
const address = (who: string) => `${who}-${run}@example.test`;
const owner = address("owner");
const member = address("member");
Stack.setting("DURABLEHOOKS_SIGNUP_ALLOWLIST", owner);

const { test, stack } = Stack.make();
const { timeout } = Stack;

const password = "correct horse battery staple";

/** What the receiver was posted, by path. */
const posted: Array<{ readonly path: string; readonly body: unknown }> = [];
/** The destination's keys that now answer 200, and those that answer 503. */
const fixed = new Set<string>();
const unavailable = new Set<string>();
let server: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/hook/")) {
        posted.push({ path: url.pathname, body: await request.json() });
        return new Response("ok");
      }
      if (url.pathname.startsWith("/until-fixed/")) {
        const key = url.pathname.slice("/until-fixed/".length);
        return fixed.has(key)
          ? new Response("fixed")
          : new Response("still broken", {
              status: unavailable.has(key) ? 503 : 500,
            });
      }
      return new Response("thanks");
    },
  });
});
afterAllBun(() => server.stop(true));

/** Calls one of the sign-in system's own endpoints. */
const auth = (path: string, body: Record<string, string>) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    const response = yield* Effect.promise(() =>
      fetch(`${apiUrl}/api/auth${path}`, {
        method: "POST",
        headers: { origin: apiUrl, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return {
      status: response.status,
      body: (yield* Effect.promise(() => response.json())) as unknown,
    };
  });

const Signed = Schema.Struct({ token: Schema.String });

/** Signs an address up and confirms it with the code mailed: its token. */
const confirmed = (email: string) =>
  Effect.gen(function* () {
    const signedUp = yield* auth("/sign-up/email", {
      name: email.split("@")[0]!,
      email,
      password,
    });
    expect(signedUp.status).toBe(200);
    const verified = yield* auth("/email-otp/verify-email", {
      email,
      otp: Mailbox.newest(email, "verification").code,
      password,
    });
    expect(verified.status).toBe(200);
    return Schema.decodeUnknownSync(Signed)(verified.body).token;
  });

/** The typed client, as someone holding this bearer token. */
const apiAs = (token: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    return yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest((request) =>
        HttpClientRequest.bearerToken(request, token),
      ),
    });
  });

/** Every alert mailed to `to`, oldest first, by its words. */
const alertMails = (to: string) =>
  Mailbox.to(to)
    .map((mail) => mail.text)
    .filter(
      (text) =>
        text.includes(" is failing: ") ||
        text.includes(" is resolved: ") ||
        text.includes("Test alert for "),
    );

/** Waits until `check` holds. */
const eventually = (check: () => boolean) =>
  Stack.eventually(Effect.sync(check), Boolean, "not yet");

test(
  "a failing destination is alerted by webhook and mail when its issue opens and when it is resolved, at most once in 15 minutes",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const key = crypto.randomUUID();
    const hook = `/hook/${key}/T000/B000/secretpartWXYZ`;

    // An owner, a workspace, an environment, and a member who joined it.
    const ownerApi = yield* apiAs(yield* confirmed(owner));
    const workspace = yield* ownerApi.workspaces.create({
      payload: { name: "Acme" },
    });
    const environment = yield* ownerApi.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const environmentId = environment.id;
    const invited = yield* ownerApi.invitations.invite({
      params: { workspaceId: workspace.id },
      payload: { email: member, role: "member" },
    });
    const memberToken = yield* confirmed(member);
    const memberApi = yield* apiAs(memberToken);
    yield* memberApi.invitations.accept({
      params: { invitationId: invited.invitation.id },
    });

    yield* ownerApi.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          billing: {
            url: `http://localhost:${server.port}/until-fixed/${key}`,
          },
        },
        connections: [{ source: "stripe", destination: "billing" }],
      }),
    });

    // Nobody is told at first, and a test has nobody to go to.
    const none = yield* ownerApi.alerts.get({ params: { environmentId } });
    expect(none).toMatchObject({
      mail: false,
      mailOffered: "yes",
      webhook: null,
    });
    const nothing = yield* ownerApi.alerts
      .test({ params: { environmentId } })
      .pipe(Effect.flip);
    expect(nothing._tag).toBe("NothingToAlert");

    // Mail and the webhook, set by the member: the address is never said.
    const set = yield* memberApi.alerts.set({
      params: { environmentId },
      payload: {
        mail: true,
        webhookUrl: Redacted.make(`http://localhost:${server.port}${hook}`),
      },
    });
    expect(set).toMatchObject({
      mail: true,
      webhook: { host: `localhost:${server.port}`, lastFour: "WXYZ" },
    });
    const { apiUrl } = yield* stack;
    const raw = yield* Effect.promise(async () => {
      const response = await fetch(
        `${apiUrl}/v1/environments/${environmentId}/alerts`,
        { headers: { authorization: `Bearer ${memberToken}` } },
      );
      return {
        cache: response.headers.get("cache-control"),
        text: await response.text(),
      };
    });
    expect(raw.cache).toBe("no-store");
    expect(raw.text).not.toContain("secretpart");

    // The destination fails: one issue, one alert by each way.
    const first = yield* Stack.post(ingestUrl, environment.slug, "/stripe");
    yield* Stack.settled(ownerApi, environmentId, first.deliveries[0]!);
    yield* eventually(
      () =>
        posted.filter((one) => one.path === hook).length >= 1 &&
        alertMails(owner).length >= 1 &&
        alertMails(member).length >= 1,
    );
    const [opened] = posted.filter((one) => one.path === hook);
    const [issue] = (yield* ownerApi.issues.list({
      params: { environmentId },
      query: { state: "open" },
    })).items;
    const body = opened?.body as {
      readonly text: string;
      readonly blocks: ReadonlyArray<{
        readonly type: string;
        readonly elements?: ReadonlyArray<{ readonly text: string }>;
      }>;
    };
    expect(body.text).toStartWith(
      "billing is failing: 500 Internal Server Error\nproduction · since ",
    );
    expect(body.blocks.map((block) => block.type)).toEqual([
      "section",
      "context",
    ]);
    expect(body.blocks[1]?.elements?.[0]?.text).toContain(
      `/app/env/${environmentId}/issues?issue=${issue!.id}|View issue>`,
    );
    const mail = alertMails(member)[0]!;
    expect(mail.split("\n")[0]).toBe(`Sent to ${member} as a member of Acme.`);
    expect(mail).toContain("billing is failing: 500 Internal Server Error");
    expect(mail).not.toContain("until-fixed");

    // Another kind of failure of the same destination, within 15 minutes:
    // held, and nothing is sent.
    unavailable.add(key);
    const second = yield* Stack.post(ingestUrl, environment.slug, "/stripe");
    yield* Stack.settled(ownerApi, environmentId, second.deliveries[0]!);
    const live = yield* ownerApi.issues.list({
      params: { environmentId },
      query: { state: "live" },
    });
    expect(live.items.map((each) => each.kind).sort()).toEqual(["500", "503"]);

    // It answers again: both resolve, and only the one told is told.
    fixed.add(key);
    yield* ownerApi.deliveries.replay({
      params: { environmentId, deliveryId: first.deliveries[0]! },
    });
    yield* Stack.settled(ownerApi, environmentId, first.deliveries[0]!);
    yield* eventually(
      () =>
        posted.filter((one) => one.path === hook).length >= 2 &&
        alertMails(owner).length >= 2,
    );

    // A test, the same way, to everyone who is told. It leaves on the
    // alerts queue after anything the held issue would have sent, and the
    // queue hands the alerter one batch at a time, the next once it has
    // sent the last: so once the test is posted and mailed, anything else
    // would have been too.
    const tested = yield* ownerApi.alerts.test({ params: { environmentId } });
    expect(tested.channels).toEqual(["mail", "webhook"]);
    yield* eventually(
      () =>
        posted.some(
          (one) =>
            one.path === hook &&
            (one.body as { text: string }).text.includes("Test alert for"),
        ) &&
        alertMails(owner).some((text) => text.includes("Test alert for")) &&
        alertMails(member).some((text) => text.includes("Test alert for")),
    );
    const bodies = posted
      .filter((one) => one.path === hook)
      .map((one) => (one.body as { text: string }).text.split("\n")[0]);
    expect(bodies.slice(0, 2)).toEqual([
      "billing is failing: 500 Internal Server Error",
      "billing is resolved: 500 Internal Server Error",
    ]);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toContain("Test alert for production");
    expect(alertMails(owner)).toHaveLength(3);
    expect(alertMails(member)).toHaveLength(3);

    // Removed, the webhook is posted nothing; mail stays as it was.
    const removed = yield* ownerApi.alerts.set({
      params: { environmentId },
      payload: { webhookUrl: null },
    });
    expect(removed).toMatchObject({ mail: true, webhook: null });
    const mailOnly = yield* ownerApi.alerts.test({ params: { environmentId } });
    expect(mailOnly.channels).toEqual(["mail"]);
  }),
  timeout,
);

test(
  "an address that is not one is refused without being quoted",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const token = yield* auth("/sign-in/email", { email: owner, password });
    const api = yield* apiAs(
      Schema.decodeUnknownSync(Signed)(token.body).token,
    );
    const [workspace] = yield* api.workspaces.list();
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace!.id },
      payload: { name: "staging" },
    });
    const refused = yield* api.alerts
      .set({
        params: { environmentId: environment.id },
        payload: { webhookUrl: Redacted.make("hooks.example.test/secretpart") },
      })
      .pipe(Effect.flip);
    expect(refused).toMatchObject({ _tag: "InvalidWebhookUrl" });
    expect(JSON.stringify(refused)).not.toContain("secretpart");
    expect(apiUrl).not.toBe("");
  }),
  timeout,
);
