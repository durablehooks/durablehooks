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
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  Notice,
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
  ]) {
    expect(Result.isFailure(Schema.decodeUnknownResult(Json)(body))).toBe(true);
  }
});

test("sign-ups, new workspaces and milestones go to the growth channel", () => {
  expect(new Set(notices.map(channelOf))).toEqual(new Set(["growth"]));
});
