/**
 * The operator audit's listener: an ended row of the operator log is told
 * as the notice of its kind (a sign-in, or any other action, one this file
 * has never heard of included), copied from the row field by field, and a
 * row that has not ended is told as nothing.
 */
import { describe, expect } from "bun:test";
import { Notices } from "@durablehooks/notices/application/Notices";
import {
  type Notice,
  OperatorActed,
  OperatorSignedIn,
} from "@durablehooks/notices/domain/Notice";
import { OperatorLogListener } from "@durablehooks/tenancy/application/OperatorLogListener";
import {
  ActionName,
  OperatorAction,
  OperatorActionId,
  passkeySignIn,
  signIn,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer } from "effect";
import * as OperatorNotices from "../src/OperatorNotices.ts";

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z");
const endedAt = DateTime.makeUnsafe("2026-11-30T12:00:02Z");

const row = (overrides: Partial<OperatorAction> = {}) =>
  new OperatorAction({
    id: OperatorActionId.make("opa_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    at,
    operatorUserId: UserId.make("usr_operator"),
    operatorEmail: "operator@example.com",
    action: ActionName.make("environment.delete"),
    target: {
      kind: "environment",
      id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
      label: "acme-prod",
    },
    reason: "asked by its owner",
    outcome: "succeeded",
    endedAt,
    ...overrides,
  });

describe("OperatorNotices", () => {
  it.effect("Slack route names and the reason stay in the operator log", () =>
    Effect.sync(() => {
      const action = row({
        action: ActionName.make("slack.channels"),
        target: {
          kind: "slack",
          id: "channels",
          label: "v2 #private-usage, deploys to #private-deploys",
        },
        reason: "Move to #private-deploys",
      });
      expect(
        OperatorNotices.noticeOf({ action, recorded: true }),
      ).toMatchObject({ action: "slack.channels", target: null, reason: null });
    }),
  );
  it.effect("an action is told as what the log holds, and how it ended", () =>
    Effect.sync(() => {
      expect(
        OperatorNotices.noticeOf({
          action: row({ outcome: "failed" }),
          recorded: false,
        }),
      ).toEqual(
        new OperatorActed({
          entryId: "opa_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
          operatorEmail: "operator@example.com",
          action: "environment.delete",
          target: {
            kind: "environment",
            id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
            label: "acme-prod",
          },
          reason: "asked by its owner",
          outcome: "failed",
          recorded: false,
          at,
        }),
      );
    }),
  );

  it.effect(
    "an action added after this was written is told too, by its name",
    () =>
      Effect.sync(() => {
        const notice = OperatorNotices.noticeOf({
          action: row({
            action: ActionName.make("workspace.rename"),
            target: null,
            reason: null,
          }),
          recorded: true,
        });
        expect(notice).toMatchObject({
          _tag: "OperatorActed",
          action: "workspace.rename",
          target: null,
          reason: null,
        });
      }),
  );

  it.effect("a sign-in is told as one, with the account if it got one", () =>
    Effect.sync(() => {
      expect(
        OperatorNotices.noticeOf({
          action: row({
            action: signIn,
            operatorUserId: null,
            target: null,
            reason: null,
            outcome: "failed",
          }),
          recorded: true,
        }),
      ).toEqual(
        new OperatorSignedIn({
          entryId: "opa_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
          email: "operator@example.com",
          operatorId: null,
          way: "password",
          outcome: "failed",
          recorded: true,
          at,
        }),
      );
    }),
  );

  it.effect("a sign-in with a passkey is told as a sign-in, that way", () =>
    Effect.sync(() => {
      expect(
        OperatorNotices.noticeOf({
          action: row({
            action: passkeySignIn,
            operatorUserId: UserId.make("usr_9"),
            target: null,
            reason: null,
            outcome: "succeeded",
          }),
          recorded: true,
        }),
      ).toEqual(
        new OperatorSignedIn({
          entryId: "opa_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
          email: "operator@example.com",
          operatorId: "usr_9",
          way: "passkey",
          outcome: "succeeded",
          recorded: true,
          at,
        }),
      );
    }),
  );

  it.effect("a row that has not ended is told as nothing", () =>
    Effect.gen(function* () {
      const sent: Array<Notice> = [];
      const listener = yield* Effect.gen(function* () {
        return yield* OperatorLogListener;
      }).pipe(
        Effect.provide(
          OperatorNotices.layer.pipe(
            Layer.provide(
              Layer.succeed(
                Notices,
                Notices.of({
                  send: (notice) => Effect.sync(() => sent.push(notice)),
                }),
              ),
            ),
          ),
        ),
      );

      yield* listener.ended({
        action: row({ outcome: "started", endedAt: null }),
        recorded: true,
      });
      yield* listener.ended({ action: row(), recorded: true });

      expect(sent.map((notice) => notice._tag)).toEqual(["OperatorActed"]);
    }),
  );
});
