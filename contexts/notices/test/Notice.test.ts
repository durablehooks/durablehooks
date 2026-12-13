/**
 * A notice's channel, and its JSON form, which is what crosses the queue:
 * each kind comes back as it went, and a body that is not a notice does
 * not decode.
 */
import { expect, test } from "bun:test";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Result, Schema } from "effect";
import {
  channelOf,
  DeployEnded,
  DeployStarted,
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  Notice,
  OperatorActed,
  OperatorSignedIn,
  SignedUp,
  WorkspaceCreated,
} from "../src/domain/Notice.ts";

const at = DateTime.makeUnsafe("2026-11-30T12:04:31.250Z");

const notices: ReadonlyArray<Notice> = [
  new SignedUp({
    userId: "usr_1",
    email: "ada@example.com",
    name: null,
    admission: "listed",
    at,
  }),
  new SignedUp({
    userId: "usr_2",
    email: "grace@example.com",
    name: null,
    admission: null,
    open: true,
    at,
  }),
  new WorkspaceCreated({
    workspaceId: "org_1",
    name: "Analytical Engines",
    slug: "ws-1",
    creatorId: "usr_1",
    creatorEmail: "ada@example.com",
    at,
  }),
  new FirstRequest({
    environmentId: EnvironmentId.local,
    source: "stripe",
    at,
  }),
  new FirstRequest({ environmentId: EnvironmentId.local, source: null, at }),
  new FirstDelivery({ environmentId: EnvironmentId.local, via: "listen", at }),
  new MachineLinked({ environmentId: EnvironmentId.local, at }),
  new OperatorActed({
    entryId: "opa_1",
    operatorEmail: "operator@example.com",
    action: "environment.delete",
    target: { kind: "environment", id: "env_1", label: "acme-prod" },
    reason: "asked by its owner",
    outcome: "succeeded",
    recorded: true,
    at,
  }),
  new OperatorActed({
    entryId: "opa_2",
    operatorEmail: "operator@example.com",
    action: "person.disable",
    target: { kind: "user", id: "usr_1" },
    reason: null,
    outcome: "failed",
    recorded: false,
    at,
  }),
  new OperatorSignedIn({
    entryId: "opa_3",
    email: "operator@example.com",
    operatorId: null,
    way: "password",
    outcome: "failed",
    recorded: true,
    at,
  }),
  new DeployStarted({
    stage: "prod",
    runId: "42",
    runUrl: "https://github.com/durablehooks/durablehooks/actions/runs/42",
    commit: "3f9c2a1",
    subject: "Fix the pager",
    actor: "ada",
    at,
  }),
  new DeployEnded({
    stage: "prod",
    runId: "42",
    runUrl: "https://github.com/durablehooks/durablehooks/actions/runs/42",
    commit: "3f9c2a1",
    subject: "Fix the pager",
    actor: "ada",
    outcome: "failed",
    hint: "cloudflare-refused",
    at,
  }),
];

const Json = Schema.toCodecJson(Notice);

test("each kind crosses the queue as JSON and comes back whole", () => {
  for (const notice of notices) {
    const sent: unknown = JSON.parse(
      JSON.stringify(Schema.encodeSync(Json)(notice)),
    );
    expect(Schema.decodeUnknownSync(Json)(sent)).toEqual(notice);
  }
});

test("a body that is not a notice does not decode", () => {
  for (const body of [
    null,
    "text",
    { _tag: "Nonsense" },
    { _tag: "SignedUp" },
    { _tag: "FirstRequest", environmentId: "not-an-id", source: null, at },
    { _tag: "FirstDelivery", environmentId: EnvironmentId.local, via: "email" },
    {
      _tag: "OperatorActed",
      entryId: "opa_1",
      operatorEmail: "operator@example.com",
      action: "environment.suspend",
      target: null,
      reason: null,
      // Never `started`: a notice is sent once the action has ended.
      outcome: "started",
      recorded: true,
      at: "2026-11-30T12:04:31.250Z",
    },
    // GitHub's own word for an outcome is not the notice's.
    {
      _tag: "DeployEnded",
      stage: "prod",
      runId: "42",
      runUrl: "https://github.com/x/y/actions/runs/42",
      commit: "3f9c2a1",
      subject: "",
      actor: "ada",
      outcome: "success",
      hint: null,
      at: "2026-11-30T12:04:31.250Z",
    },
  ]) {
    expect(Result.isFailure(Schema.decodeUnknownResult(Json)(body))).toBe(true);
  }
});

/**
 * `SignedUp` as it was before sign-up could be open: what a notifier
 * deployed a moment before the API Worker decodes with.
 */
class SignedUpBefore extends Schema.TaggedClass<SignedUpBefore>()("SignedUp", {
  userId: Schema.NonEmptyString,
  email: Schema.String,
  name: Schema.NullOr(Schema.String),
  admission: Schema.NullOr(
    Schema.Literals(["listed", "added", "invited", "operator"]),
  ),
  at: Schema.DateTimeUtc,
}) {}

test("a sign-up let in by open sign-up reads to a notifier from before, and one from before reads now", () => {
  const Before = Schema.toCodecJson(SignedUpBefore);
  const open = new SignedUp({
    userId: "usr_2",
    email: "grace@example.com",
    name: "Grace",
    admission: null,
    open: true,
    at,
  });
  const sent: unknown = JSON.parse(
    JSON.stringify(Schema.encodeSync(Json)(open)),
  );

  // An older notifier reads it as a sign-up it cannot say the way in of.
  expect(Schema.decodeUnknownSync(Before)(sent)).toEqual(
    new SignedUpBefore({
      userId: "usr_2",
      email: "grace@example.com",
      name: "Grace",
      admission: null,
      at,
    }),
  );

  const older: unknown = JSON.parse(
    JSON.stringify(
      Schema.encodeSync(Before)(
        new SignedUpBefore({
          userId: "usr_1",
          email: "ada@example.com",
          name: null,
          admission: "added",
          at,
        }),
      ),
    ),
  );
  const read = Schema.decodeUnknownSync(Json)(older);
  expect(read).toEqual(
    new SignedUp({
      userId: "usr_1",
      email: "ada@example.com",
      name: null,
      admission: "added",
      at,
    }),
  );
  expect(read._tag === "SignedUp" && read.open).toBeUndefined();
});

test("open sign-up is never said any way but one", () => {
  for (const open of [false, "true", "yes", null]) {
    expect(
      Result.isFailure(
        Schema.decodeUnknownResult(Json)({
          _tag: "SignedUp",
          userId: "usr_1",
          email: "ada@example.com",
          name: null,
          admission: null,
          open,
          at: "2026-11-30T12:04:31.250Z",
        }),
      ),
    ).toBe(true);
  }
});

test("usage, operator activity and deploys have independent channels", () => {
  expect(
    Object.fromEntries(notices.map((n) => [n._tag, channelOf(n)])),
  ).toEqual({
    SignedUp: "usage",
    WorkspaceCreated: "usage",
    FirstRequest: "usage",
    FirstDelivery: "usage",
    MachineLinked: "usage",
    OperatorActed: "growth",
    OperatorSignedIn: "growth",
    DeployStarted: "deploys",
    DeployEnded: "deploys",
  });
});
