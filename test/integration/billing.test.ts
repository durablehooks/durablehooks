/**
 * A workspace's plan held through the whole stack (docs/billing.md):
 * webhooks in at ingest, counted on the `billable` meter in the object,
 * reported on the usage queue, recorded in the ledger by the meter Worker,
 * which sums the workspace's month, reads its plan (Free: no row), works
 * out its terms and tells each environment with its settle; then ingest
 * refuses the workspace's webhooks with 429 and `Retry-After`, until the
 * month ends. A test event still goes through, and another workspace of
 * the same person, which counted little, is not refused.
 *
 * What the workspace used is then read back from the API
 * (`GET /v1/workspaces/:id/usage`), by its owner and by a key of one of
 * its environments, and by nobody else.
 *
 * Free's limits at the API (docs/billing.md, "The limits at the API"): a
 * third environment refused and a member's local one not counted; a
 * third Free workspace refused; a destination given more retries than
 * Free's 9 refused at apply; a fourth member refused at inviting, an
 * invitation that replaces one counted once, and an invitation accepted
 * into a workspace that filled meanwhile (it was Pro when they were sent,
 * written into the stage's control database as billing will) refused.
 *
 * Sign-in on, with mail (invitations need it, and every account here
 * confirms its address with the code it is mailed, `Mailbox.ts`), and
 * billing on (`DURABLEHOOKS_BILLING`), with Free's allowance made 5
 * (`DURABLEHOOKS_FREE_ALLOWANCE`, a local stack's only), so 110% of it is
 * the sixth billable delivery. Reports go every second
 * (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`). Every other file has billing off,
 * the default, and nothing is ever refused there: `usage.test.ts` sends
 * webhooks past this allowance and the plan's own.
 */
import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { InvitationId } from "@durablehooks/tenancy/domain/Invitation";
import { DateTime, Effect, Redacted, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as StageFiles from "../support/StageFiles.ts";
import * as Mailbox from "./Mailbox.ts";
import * as Stack from "./Stack.ts";

/** Addresses no other run used, so no mail but this run's names them. */
const run = crypto.randomUUID().slice(0, 8);
const address = (who: string) => `billing-${who}-${run}@example.test`;
const owner = address("owner");
const limited = address("limited");
const filled = address("filled");

process.env["DURABLEHOOKS_AUTH"] = "true";
Stack.setting(
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
  [owner, limited, filled].join(","),
);
Stack.setting("DURABLEHOOKS_MAIL_FROM", "noreply@mail.example.test");
Stack.setting("DURABLEHOOKS_BILLING", "true");
Stack.setting("DURABLEHOOKS_FREE_ALLOWANCE", "5");
// Reports within a second of a count, so the meter decides within seconds.
Stack.setting("DURABLEHOOKS_USAGE_FLUSH_SECONDS", "1");

const { test, stack } = Stack.make();

const password = "correct horse battery staple";
const timeout = { timeout: 180_000 };

/** Free's allowance on this stack, and the count it is refused from. */
const allowance = 5;
const refusedFrom = Math.ceil(allowance * 1.1);

const SignedIn = Schema.Struct({ token: Schema.String });

/** The API, as `dh` calls it, with a bearer token: a session's or a key's. */
const apiAs = (token: string) =>
  Effect.flatMap(stack, ({ apiUrl }) =>
    HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(token),
      ),
    }),
  );

/**
 * Someone signed up (which something must allow) and in, with the code
 * their address is mailed: the API, as `dh` calls it.
 */
const signedIn = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    const post = (path: string, json: object) =>
      Effect.promise(async () => {
        const response = await fetch(`${apiUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: apiUrl },
          body: JSON.stringify(json),
        });
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      });
    const signUp = yield* post("/api/auth/sign-up/email", {
      name: email.split("@")[0]!,
      email,
      password,
    });
    expect(signUp.status).toBe(200);
    const verified = yield* post("/api/auth/email-otp/verify-email", {
      email,
      otp: Mailbox.newest(email, "verification").code,
      password,
    });
    expect(verified.status).toBe(200);
    const { token } = yield* Schema.decodeUnknownEffect(SignedIn)(
      verified.body,
    ).pipe(Effect.orDie);
    return yield* apiAs(token);
  });

/** How a call ended: `ok`, or its error's tag. */
const outcome = <A, E extends { readonly _tag: string }, R>(
  call: Effect.Effect<A, E, R>,
) =>
  call.pipe(
    Effect.map(() => "ok"),
    Effect.catch((error) => Effect.succeed(error._tag)),
  );

/**
 * Runs a statement on the stage's local control database, the file the
 * simulator keeps it in, as `invitations.test.ts` does, and says how many
 * rows it changed.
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
      // The ledger, which has no such table.
    } finally {
      db.close();
    }
  }
  if (changed === 0) {
    throw new Error(`Nothing in the control database matched: ${statement}`);
  }
  return changed;
};

/** A webhook to an environment's address, as a sender posts it. */
const webhook = (slug: string) =>
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    return yield* Effect.promise(async () => {
      const response = await fetch(`${ingestUrl}/in/${slug}/stripe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"type":"invoice.paid"}',
      });
      return {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
        body: (await response.json()) as Record<string, unknown>,
      };
    });
  });

test(
  "a Free workspace past 110% of its allowance is refused at ingest until the month ends; a test event still goes through",
  Effect.gen(function* () {
    const api = yield* signedIn(owner);
    const workspace = yield* api.workspaces.create({
      payload: { name: "Busy Ltd" },
    });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    // A second Free workspace of the same person, which counts little.
    const quiet = yield* api.workspaces.create({
      payload: { name: "Quiet Ltd" },
    });
    const quietEnvironment = yield* api.environments.create({
      params: { workspaceId: quiet.id },
      payload: { name: "production" },
    });

    // Routed nowhere, each webhook is one billable delivery: up to 110%
    // nothing is refused, since nothing past it has been counted.
    for (let n = 0; n < refusedFrom; n++) {
      expect((yield* webhook(environment.slug)).status).toBe(200);
    }
    // Once the meter has recorded them and told the environment, ingest
    // refuses. Until then each webhook is taken and counted, which only
    // takes the workspace further past.
    const refused = yield* webhook(environment.slug).pipe(
      Effect.flatMap((sent) =>
        sent.status === 429
          ? Effect.succeed(sent)
          : sent.status === 200
            ? Effect.fail("not refused yet")
            : Effect.die(`ingest answered ${sent.status}`),
      ),
      Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 160 }),
    );

    expect(refused.status).toBe(429);
    expect(String(refused.body["error"])).toStartWith("Allowance reached");
    // Until the month ends, said at most a day ahead, so the sender
    // retries.
    const wait = Number(refused.retryAfter);
    expect(Number.isInteger(wait)).toBe(true);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(86_400);

    // Refused again: a refused webhook counts nothing, so cannot lift it.
    expect((yield* webhook(environment.slug)).status).toBe(429);

    // A test event is never refused for the allowance.
    const tested = yield* api.sources.test({
      params: {
        environmentId: environment.id,
        source: SourceName.make("stripe"),
      },
      payload: { body: '{"type":"invoice.paid"}' },
    });
    expect(tested.held).toBe(false);

    // The other workspace has its own allowance.
    expect((yield* webhook(quietEnvironment.slug)).status).toBe(200);

    // What the workspace used, as its owner reads it: the ledger already
    // held enough to refuse, so it says so.
    const used = yield* api.usage.workspace({
      params: { workspaceId: workspace.id },
    });
    if (!used.billing) {
      return yield* Effect.die("billing is on, and the answer says it is off");
    }
    const now = yield* DateTime.now;
    expect(used.plan.name).toBe("free");
    expect(used.plan.allowance).toBe(allowance);
    expect(used.plan.maxRetries).toBe(9);
    expect(DateTime.toEpochMillis(used.period.start)).toBeLessThanOrEqual(
      DateTime.toEpochMillis(now),
    );
    expect(DateTime.toEpochMillis(used.period.end)).toBeGreaterThan(
      DateTime.toEpochMillis(now),
    );
    expect(used.used).toBeGreaterThanOrEqual(refusedFrom);
    expect(used.state).toBe("refused");
    expect(used.refusedUntil).toEqual(used.period.end);
    expect(used.environments.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: environment.id, name: "production" },
    ]);
    expect(used.environments[0]!.used).toBe(used.used);

    // A key of one of its environments reads the same; of another
    // workspace's, nothing.
    const key = yield* api.keys.issue({
      params: { environmentId: environment.id },
      payload: { name: "ci" },
    });
    const asKey = yield* apiAs(Redacted.value(key.secret));
    const byKey = yield* asKey.usage.workspace({
      params: { workspaceId: workspace.id },
    });
    // Read apart from the owner's, so a webhook taken before the refusal
    // landed may have reached the ledger in between: never fewer.
    if (!byKey.billing) {
      throw new Error("billing is on for this stack");
    }
    expect(byKey.plan.name).toBe(used.plan.name);
    expect(byKey.environments.map(({ id }) => id)).toEqual([environment.id]);
    expect(byKey.used).toBeGreaterThanOrEqual(used.used);
    expect(JSON.stringify(byKey)).not.toContain(environment.slug);
    expect(
      yield* outcome(
        asKey.usage.workspace({ params: { workspaceId: quiet.id } }),
      ),
    ).toBe("Forbidden");
  }),
  timeout,
);

test(
  "Free's limits: a third environment, a third Free workspace, retries past 9; a local environment is not counted",
  Effect.gen(function* () {
    const api = yield* signedIn(limited);
    const workspace = yield* api.workspaces.create({
      payload: { name: "Limited Ltd" },
    });
    const environment = (name: string) =>
      api.environments.create({
        params: { workspaceId: workspace.id },
        payload: { name },
      });
    const production = yield* environment("production");
    yield* environment("staging");

    const third = yield* environment("preview").pipe(Effect.flip);
    // A member's own local environment is never counted, nor refused.
    const local = yield* api.environments.local({
      params: { workspaceId: workspace.id },
    });

    expect(third._tag).toBe("PlanLimitReached");
    expect(third).toMatchObject({
      limit: "environments",
      plan: "free",
      allowed: 2,
      message: "Free includes 2 environments. Upgrade the plan to add another.",
    });
    expect(local.localTo).not.toBeNull();
    expect(
      (yield* api.environments.list({
        params: { workspaceId: workspace.id },
      })).map((entry) => entry.name),
    ).toEqual(["production", "staging", "local"]);

    // A second Free workspace, and not a third.
    yield* api.workspaces.create({ payload: { name: "Second Ltd" } });
    const thirdWorkspace = yield* api.workspaces
      .create({ payload: { name: "Third Ltd" } })
      .pipe(Effect.flip);
    expect(thirdWorkspace).toMatchObject({
      _tag: "PlanLimitReached",
      limit: "workspaces",
      plan: "free",
      allowed: 2,
    });
    expect((yield* api.workspaces.list()).map((entry) => entry.name)).toEqual([
      "Limited Ltd",
      "Second Ltd",
    ]);

    // Retries past Free's 9 are refused at apply, and nothing applied.
    const routing = (retries: number) =>
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: "https://app.example.com/hooks", retries },
        },
        connections: [{ source: "stripe", destination: "app" }],
      });
    const tooMany = yield* api.routing
      .apply({
        params: { environmentId: production.id },
        query: {},
        payload: routing(10),
      })
      .pipe(Effect.flip);
    expect(tooMany).toMatchObject({
      _tag: "PlanLimitReached",
      limit: "retries",
      plan: "free",
      allowed: 9,
      message:
        "Free allows 9 retries a destination, and app has 10. Give it 9 or fewer, or upgrade the plan.",
    });
    expect(
      (yield* api.routing.get({ params: { environmentId: production.id } }))
        .definition.connections,
    ).toEqual([]);
    const applied = yield* api.routing.apply({
      params: { environmentId: production.id },
      query: {},
      payload: routing(9),
    });
    expect(applied.definition.destinations["app"]?.retries).toBe(9);
  }),
  timeout,
);

test(
  "a fourth member is refused at inviting, and at accepting into a workspace that filled meanwhile",
  Effect.gen(function* () {
    const api = yield* signedIn(filled);
    const workspace = yield* api.workspaces.create({
      payload: { name: "Filled Ltd" },
    });
    const workspaceId = workspace.id;
    const invite = (email: string) =>
      api.invitations.invite({
        params: { workspaceId },
        payload: { email, role: "member" },
      });
    const ana = address("ana");
    const ben = address("ben");
    const cal = address("cal");

    // The owner and two invitations make three.
    yield* invite(ana);
    yield* invite(ben);
    const fourth = yield* invite(cal).pipe(Effect.flip);
    // Inviting one of them again replaces theirs: still three.
    const again = yield* outcome(invite(ben));

    expect(fourth).toMatchObject({
      _tag: "PlanLimitReached",
      limit: "members",
      plan: "free",
      allowed: 3,
      message:
        "Free includes 3 members, pending invitations counted. Revoke an invitation, or upgrade the plan.",
    });
    expect(again).toBe("ok");
    expect(Mailbox.to(cal)).toEqual([]);

    // On Pro for a while, as billing will write it: a third invitation
    // goes. Back on Free, the first two accept, and the third would make
    // four.
    inControlDatabase(
      `insert into workspace_plans (workspace_id, plan, updated_at) values (?, 'pro', ?)`,
      workspaceId,
      Date.now(),
    );
    const third = yield* invite(cal);
    inControlDatabase(
      `delete from workspace_plans where workspace_id = ?`,
      workspaceId,
    );
    const pending = yield* api.invitations.pending({ params: { workspaceId } });
    const idOf = (email: string) =>
      pending.find((invitation) => invitation.email === email)!.id;
    const joins = (email: string, id: string) =>
      Effect.flatMap(signedIn(email), (asThem) =>
        outcome(
          asThem.invitations.accept({
            params: { invitationId: InvitationId.make(id) },
          }),
        ),
      );

    expect(yield* joins(ana, idOf(ana))).toBe("ok");
    expect(yield* joins(ben, idOf(ben))).toBe("ok");
    expect(yield* joins(cal, third.invitation.id)).toBe("PlanLimitReached");
    expect(
      (yield* api.workspaces.members({ params: { workspaceId } })).map(
        (member) => member.email,
      ),
    ).toEqual([filled, ana, ben]);
  }),
  timeout,
);
