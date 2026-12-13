/**
 * Edit and send, on a request (docs/definition.md, "Edit and send"): what
 * the dialog prefills and leaves out, how what was typed is read, what it
 * sends (a test event from the request's source, through the test-event
 * endpoint), that the body never reaches the Model, a body it cannot edit,
 * and that the new request is opened, on its page or beside the list.
 */
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { stripe } from "@durablehooks/signatures/domain/presets/Stripe";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { describe, expect, test } from "bun:test";
import { DateTime, Effect, Result, Schema } from "effect";
import * as Edit from "../../src/app/domain/EditAndSend.ts";
import {
  EditAndSend,
  EditAndSendEvents,
  EditAndSendMessage,
  EditAndSendNoDeps,
  SendEdited,
} from "../../src/app/pages/requests/EditAndSend.ts";
import {
  PlanReplay,
  ReplayRequest,
  RequestPageEvents,
  RequestPageMessage,
  RequestPageNoDeps,
} from "../../src/app/pages/requests/RequestPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { environmentId, replayPlan, requestId } from "./fixtures.ts";
import { checkedTimeline } from "./timelines.ts";
import { failures, passed, verdict } from "./verdicts.ts";

/** Routing in which `stripe` verifies as `verify` says, sent to `app` or not. */
const routingWith = (verify: unknown, routed = true) =>
  new AppliedRouting({
    version: 1,
    appliedAt: null,
    definition: Schema.decodeUnknownSync(RoutingDefinition)({
      sources: { stripe: verify === undefined ? {} : { verify } },
      destinations: { app: { url: "https://app.acme.test/hooks" } },
      connections: routed ? [{ source: "stripe", destination: "app" }] : [],
    }),
  });

/** Stripe's worked example, as received, with what the network added. */
const stored = (overrides: Partial<RequestDetail> = {}) =>
  new RequestDetail({
    id: requestId(1),
    environmentId,
    receivedAt: DateTime.makeUnsafe(stripe.example.at),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    headers: {
      ...stripe.example.headers,
      "content-type": "application/json",
      "user-agent": "Stripe/1.0",
      host: "in.acme.test",
      "content-length": "71",
      "cf-ray": "8f1",
      "x-forwarded-proto": "https",
      traceparent: "00-abc-def-01",
      "x-durablehooks-verified": "true",
    },
    body: new TextEncoder().encode(stripe.example.body),
    verification: verdict(passed()),
    test: false,
    ...overrides,
  });

describe("what the dialog can edit", () => {
  test("a text body, up to 256 KiB", () => {
    expect(Edit.editable(new TextEncoder().encode('{"a":1}'))).toEqual({
      _tag: "Text",
      text: '{"a":1}',
    });
    expect(Edit.editable(new Uint8Array(0))).toEqual({
      _tag: "Text",
      text: "",
    });
    const large = new Uint8Array(Edit.maxEditableBytes + 1).fill(0x61);
    expect(Edit.editable(large)).toEqual({
      _tag: "TooLarge",
      size: Edit.maxEditableBytes + 1,
    });
    expect(Edit.editable(new Uint8Array([0xff, 0xfe]))).toEqual({
      _tag: "Binary",
      size: 2,
    });
  });

  test("why one cannot be edited, in a sentence", () => {
    expect(Edit.notEditable({ _tag: "Binary", size: 2 })).toBe(
      "Its body is 2 B, not text: it cannot be edited.",
    );
    expect(Edit.notEditable({ _tag: "TooLarge", size: 300 * 1024 })).toBe(
      "Its body is over 256 KB: it cannot be edited.",
    );
  });
});

describe("the headers a scheme makes, left out of the prefill", () => {
  test.each([
    [
      "routing's scheme now",
      routingWith("stripe"),
      undefined,
      ["stripe-signature"],
    ],
    [
      "the scheme it was checked as, before routing is read",
      undefined,
      "stripe",
      ["stripe-signature"],
    ],
    [
      "both, when routing verifies it otherwise now",
      routingWith("standard-webhooks"),
      "stripe",
      [
        "webhook-id",
        "webhook-timestamp",
        "webhook-signature",
        "stripe-signature",
      ],
    ],
    [
      "none, for a source that does not verify",
      routingWith(undefined),
      undefined,
      [],
    ],
    [
      "none, for a pattern checked as and no longer written",
      undefined,
      "hmac",
      [],
    ],
  ] as const)("%s", (_, routing, checkedAs, made) => {
    expect(
      [...Edit.madeHeaders({ routing, source: "stripe", checkedAs })].sort(),
    ).toEqual([...made].sort());
  });

  test("the prefill keeps what the receiver reads, by name, and says what it left out", () => {
    const prefill = Edit.prefill(
      stored().headers,
      Edit.madeHeaders({
        routing: routingWith("stripe"),
        source: "stripe",
        checkedAs: "stripe",
      }),
    );
    expect(prefill.text).toBe(
      "content-type: application/json\nuser-agent: Stripe/1.0",
    );
    expect(prefill.made).toEqual(["stripe-signature"]);
    expect([...prefill.dropped].sort()).toEqual([
      "cf-ray",
      "content-length",
      "host",
      "traceparent",
      "x-durablehooks-verified",
      "x-forwarded-proto",
    ]);
  });
});

describe("reading what was typed", () => {
  test("headers, one name: value a line, names in lower case", () => {
    expect(
      Edit.readHeaders(
        "Content-Type: application/json\n\n  x-shop: a:b  \r\nx-empty:",
      ),
    ).toEqual(
      Result.succeed({
        "content-type": "application/json",
        "x-shop": "a:b",
        "x-empty": "",
      }),
    );
    expect(Edit.readHeaders("")).toEqual(Result.succeed({}));
  });

  test.each([
    [
      "content-type application/json",
      "Line 1 of the headers is not name: value.",
    ],
    [": nothing", "Line 1 of the headers is not name: value."],
    ["a\\b: c", 'Line 1: "a\\b" is not a header name HTTP allows.'],
    ["x-a: 1\nX-A: 2", "x-a is given twice. Give each header once."],
    [
      "x-durablehooks-test: false",
      "x-durablehooks-test is never sent on to a destination. Leave it out.",
    ],
    [
      "host: evil.test",
      "host is never sent on to a destination. Leave it out.",
    ],
  ])("refuses %j", (typed, problem) => {
    expect(Edit.readHeaders(typed)).toEqual(Result.fail(problem));
  });

  test("a body over 256 KiB is refused", () => {
    expect(
      Result.isFailure(Edit.readBody("a".repeat(Edit.maxEditableBytes + 1))),
    ).toBe(true);
    expect(Edit.readBody("{}")).toEqual(Result.succeed("{}"));
  });

  test("where routing sends the source, and what it is sent as", () => {
    expect(Edit.routedNowhere(undefined, "stripe")).toBeUndefined();
    expect(Edit.routedNowhere(routingWith("stripe"), "stripe")).toBe(false);
    expect(Edit.routedNowhere(routingWith("stripe", false), "stripe")).toBe(
      true,
    );
    const request = {
      method: "POST",
      path: "/stripe",
      query: "",
      source: "stripe",
    };
    expect(Edit.sentAs(request)).toBeNull();
    expect(Edit.sentAs({ ...request, method: "PUT", query: "a=1" })).toBe(
      "Sent as POST /stripe, with no query",
    );
  });
});

describe("the dialog", () => {
  const props = {
    environmentId,
    request: stored(),
    source: "stripe",
    pushed: false,
    replayable: true,
  };
  const open = HtmlLocator.role("button", {
    name: "Edit and send this request as a test event",
  });
  const form = Locator.attr("data-slot", "edit-and-send-form");

  it.effect("opens prefilled, and says what it is and how it is signed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EditAndSendNoDeps, props);
      s.loaded("routing", routingWith("stripe"));
      s.expect(Locator.attr("data-slot", "edit-and-send-dialog")).toBeAbsent();
      s.click(open);
      // What a test event is, and which headers are left out, are the
      // ⓘs' beside these lines.
      s.expect(Locator.attr("data-slot", "edit-and-send-dialog")).toHaveText(
        /A new test event from stripe, not a replay\./,
      );
      s.expect(Locator.attr("data-slot", "signing")).toHaveText(
        "Signed with stripe's secret, as Stripe signs",
      );
      s.expect(Locator.attr("data-slot", "routed-nowhere")).toBeAbsent();
      const body = s.get(HtmlLocator.label("Body"));
      expect(body.props?.["defaultValue"]).toBe(stripe.example.body);
      const headers = s.get(HtmlLocator.label("Headers"));
      expect(headers.props?.["defaultValue"]).toBe(
        "content-type: application/json\nuser-agent: Stripe/1.0",
      );
      s.expect(Locator.attr("id", "edit-and-send-headers")).toHaveText(
        "One name: value a line.",
      );
    }),
  );

  it.effect(
    "sends what was typed as a test event from the source, and opens what it made",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EditAndSendNoDeps, props);
        s.loaded("routing", routingWith("stripe"));
        s.click(open);
        s.fire(form, "submit", {
          entries: [
            ["body", '{"id":"evt_1","type":"invoice.paid","amount":200}'],
            ["headers", "content-type: application/json\nx-tenant: acme"],
          ],
        }).expectExact(SendEdited);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          body: '{"id":"evt_1","type":"invoice.paid","amount":200}',
          headers: { "content-type": "application/json", "x-tenant": "acme" },
          pushed: false,
        });
        s.resolve(
          SendEdited,
          EditAndSendMessage.SucceededSendEdited({ requestId: requestId(9) }),
        ).emitted(EditAndSendEvents.Sent({ requestId: requestId(9) }));
        s.expect(
          Locator.attr("data-slot", "edit-and-send-dialog"),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "keeps the body out of the Model, refuses what it cannot read, and says why a send failed",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(EditAndSendNoDeps, props);
        story.loaded("routing", routingWith("stripe"));
        story.send(EditAndSendMessage.ClickedEdit());
        expect(story.model).toEqual({ open: true, error: null });
        story.send(
          EditAndSendMessage.SubmittedEdit({
            body: "{}",
            headers: "x-durablehooks-test: false",
          }),
        );
        expect(story.pending).toEqual([]);
        expect(story.model.error).toBe(
          "x-durablehooks-test is never sent on to a destination. Leave it out.",
        );
        story
          .send(EditAndSendMessage.SubmittedEdit({ body: "{}", headers: "" }))
          .expectExact(SendEdited);
        story.resolve(
          SendEdited,
          EditAndSendMessage.FailedSendEdited({
            message: "The source is paused.",
          }),
        );
        expect(story.model).toEqual({
          open: true,
          error: "The source is paused.",
        });
        story
          .send(EditAndSendMessage.SubmittedEdit({ body: "{}", headers: "" }))
          .expectExact(SendEdited);
        story
          .resolve(
            SendEdited,
            EditAndSendMessage.SucceededSendEdited({ requestId: requestId(9) }),
          )
          .emitted(EditAndSendEvents.Sent({ requestId: requestId(9) }));
        // Only whether it is open and why a send failed: never what was typed.
        expect(Object.keys(story.model).sort()).toEqual(["error", "open"]);
        expect(story.model).toEqual({ open: false, error: null });
      }),
  );

  it.effect(
    "says when routing sends the source nowhere, or it does not verify",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EditAndSendNoDeps, props);
        s.loaded("routing", routingWith(undefined, false));
        s.click(open);
        s.expect(Locator.attr("data-slot", "routed-nowhere")).toHaveText(
          "No connection for stripe: it will not be delivered.",
        );
        s.expect(Locator.attr("data-slot", "signing")).toHaveText(
          "Sent unsigned: stripe does not verify",
        );
        // Checked as Stripe when it came, so its signature is still left out.
        const headers = s.get(HtmlLocator.label("Headers"));
        expect(headers.props?.["defaultValue"]).not.toMatch(/stripe-signature/);
      }),
  );

  it.effect("a body it cannot edit offers Replay instead", () =>
    Effect.gen(function* () {
      const large = stored({
        body: new Uint8Array(Edit.maxEditableBytes + 1).fill(0x61),
      });
      const s = yield* HtmlScene.make(EditAndSendNoDeps, {
        ...props,
        request: large,
      });
      s.loaded("routing", routingWith("stripe"));
      s.click(open);
      s.expect(form).toBeAbsent();
      s.expect(Locator.attr("data-slot", "not-editable")).toHaveText(
        "Its body is over 256 KB: it cannot be edited.",
      );
      s.click(
        HtmlLocator.role("button", { name: "Replay request instead" }),
      ).emitted(EditAndSendEvents.ReplayInstead());

      // Held, it is checked again, never replayed.
      const held = yield* HtmlScene.make(EditAndSendNoDeps, {
        ...props,
        request: large,
        replayable: false,
      });
      held.loaded("routing", routingWith("stripe"));
      held.click(open);
      held
        .expect(HtmlLocator.role("button", { name: "Replay request instead" }))
        .toBeAbsent();
      held
        .expect(Locator.attr("data-slot", "not-editable"))
        .toHaveText(/Check it again instead/);
    }),
  );
});

describe("Edit and send on a request", () => {
  const props = (layout: "page" | "panel") => ({
    route: AppRoute.Request({
      params: { environmentId, requestId: requestId(1) },
    }),
    now: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
    ingest: "https://in.acme.test/in/k3x9",
    environment: "production",
    local: true,
    freshness: "polling" as const,
    workspaceId: null,
    layout,
  });

  it.effect("is offered beside Replay, held or not, never with no source", () =>
    Effect.gen(function* () {
      // A scene draws no child's markup: that the child is there is that it
      // can be heard from.
      const heard = (s: {
        childEmit: (...args: ReadonlyArray<unknown>) => unknown;
        resolve: (...args: ReadonlyArray<unknown>) => unknown;
      }) => {
        try {
          s.childEmit(
            EditAndSend,
            "edit-and-send",
            EditAndSendEvents.Sent({ requestId: requestId(9) }),
          );
        } catch {
          return false;
        }
        s.resolve(Router.Push, "navigated");
        return true;
      };
      const held = yield* HtmlScene.make(RequestPageNoDeps, props("page"));
      held
        .loaded("request", stored({ verification: verdict(failures.NoMatch) }))
        .loaded("timeline", checkedTimeline(verdict(failures.NoMatch)));
      // Held, too: a test event is checked as any webhook is.
      expect(heard(held as never)).toBe(true);

      const nowhere = yield* HtmlScene.make(RequestPageNoDeps, props("page"));
      nowhere
        .loaded("request", stored({ source: null, path: "/" }))
        .loaded("timeline", checkedTimeline(verdict(passed())));
      expect(heard(nowhere as never)).toBe(false);
    }),
  );

  it.effect("on its page, opens the new request's page", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RequestPageNoDeps, props("page"));
      s.loaded("request", stored()).loaded(
        "timeline",
        checkedTimeline(verdict(passed())),
      );
      s.childEmit(
        EditAndSend,
        "edit-and-send",
        EditAndSendEvents.Sent({ requestId: requestId(9) }),
      ).expectExact(Router.Push);
      expect(s.pending[0]?.command.args).toMatchObject({
        route: { params: { environmentId, requestId: requestId(9) } },
      });
      s.resolve(Router.Push, "navigated");
    }),
  );

  it.effect("beside a list, asks the list to open it in its place", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(RequestPageNoDeps, props("panel"));
      story
        .loaded("request", stored())
        .loaded("timeline", checkedTimeline(verdict(passed())));
      story
        .send(RequestPageMessage.SentEdited({ requestId: requestId(9) }))
        .emitted(RequestPageEvents.Opened({ requestId: requestId(9) }));
    }),
  );

  it.effect(
    "Replay chosen in its place asks, as Replay request does, then replays the request",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props("page"));
        const toApp = replayPlan([{ destination: "app" }]);
        s.loaded("request", stored()).loaded(
          "timeline",
          checkedTimeline(verdict(passed())),
        );
        s.childEmit(
          EditAndSend,
          "edit-and-send",
          EditAndSendEvents.ReplayInstead(),
        ).expectExact(PlanReplay);
        s.resolve(
          PlanReplay,
          RequestPageMessage.SucceededPlanReplay({
            requestId: requestId(1),
            plan: toApp,
          }),
        );
        s.expect(Locator.text("Replay this request in production?")).toExist();
        s.click(
          Locator.inside(
            HtmlLocator.role("alertdialog"),
            HtmlLocator.role("button", { name: "Replay to app" }),
          ),
        ).expectExact(ReplayRequest);
        s.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 1 }),
        );
      }),
  );
});
