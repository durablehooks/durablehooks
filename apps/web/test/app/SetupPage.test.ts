/**
 * Get started, as a person sees it and as it asks: each state of the steps
 * (nothing yet, a webhook, connected, delivered, a delivery failing), on
 * an ordinary environment, a member's own local one on a hosted stack and
 * a stack with sign-in off; the ways to send the first webhook, chosen in
 * the address; the test event; the replay after connecting, and when not;
 * a done step opened again; and the agent prompt copied. Then the form
 * that connects, on its own: what it sends, the name it derives, what it
 * tells the screen, and a refusal said by its field.
 */
import { describe, expect, test } from "bun:test";
import { RequestListEntry } from "@durablehooks/api/Verdicts";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { HtmlCommand } from "@effect/ui/html";
import { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene, Story } from "@effect/ui/testing";
import { Select, SelectEvents } from "@effect/ui-kit";
import { DateTime, Effect } from "effect";
import {
  ConnectDestination,
  payloadOf,
  ConnectForm,
  ConnectFormEvents,
  ConnectFormMessage,
  ConnectFormNoDeps,
} from "../../src/app/components/ConnectForm.ts";
import {
  CopyAgentPrompt,
  deliveredArgs,
  ReadOwnDeliveriesAgain,
  ReplayFirstRequest,
  ResetPromptCopied,
  SendFirstTestEvent,
  SetupPageMessage,
  SetupPageNoDeps,
} from "../../src/app/pages/setup/SetupPage.ts";
import {
  SetupReplay,
  SetupReplayNoDeps,
  ReplayMessage,
  PlanRetry,
  RetryDelivery,
} from "../../src/app/pages/setup/SetupReplay.ts";
import { catalogue } from "@durablehooks/api/Providers";
import { ProviderForm } from "../../src/app/pages/connections/ProviderForm.ts";
import * as Setup from "../../src/app/domain/Setup.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  delivery,
  environmentId,
  now,
  presence,
  request,
  requestId,
  routing,
  deliveryReplayPlan,
} from "./fixtures.ts";
import { failures, verdict } from "./verdicts.ts";

const ingest = "https://in.acme.test/in/k3v8q2x9";

const hello = (overrides: Partial<RequestListEntry> = {}) =>
  request(1, {
    source: "hello",
    path: "/hello",
    deliveries: { pending: 0, delivered: 0, failed: 0 },
    ...overrides,
  });
const page = <A>(...items: ReadonlyArray<A>) => ({ items, next: null });
const none = { items: [], next: null };

const nothingRouted = routing({ destinations: {}, connections: [] });
const connected = routing({
  destinations: { app: { url: "https://example.com/webhooks" } },
  connections: [{ source: "hello", destination: "app" }],
});
const viaListen = routing({
  destinations: {
    app: { url: "http://localhost:3000/webhooks", via: "listen" },
  },
  connections: [{ source: "hello", destination: "app" }],
});
const delivered = delivery(1, {
  source: "hello",
  destination: "app",
  status: "delivered",
  responseStatus: 200,
  lastDurationMillis: 84,
});

/** The props Get started gave its form, if it drew one. */
const formProps = (view: Parameters<typeof Scene.children>[0]) =>
  Scene.children(view, ConnectForm)[0]?.props as
    Component.Props<typeof ConnectFormNoDeps> | undefined;

type Props = Parameters<typeof HtmlScene.make<typeof SetupPageNoDeps>>[1];

const props = (overrides: Partial<Props> = {}): Props => ({
  route: AppRoute.Setup({ params: { environmentId } }),
  now,
  ingest,
  freshness: "live",
  signIn: true,
  local: null,
  ...overrides,
});

/** Whether a route is an example, curl or the test event. */
const sampled = (route: Props["route"]) =>
  route.search.way === "curl" || route.search.way === "test";

/**
 * The screen, with what it reads as given: on provider setup the
 * environment's newest delivery, and on an example the deliveries of the
 * request on screen, once there is one.
 */
const open = (
  given: {
    readonly newest?: {
      readonly items: ReadonlyArray<RequestListEntry>;
      readonly next: null;
    };
    readonly latest?: {
      readonly items: ReadonlyArray<Delivery>;
      readonly next: null;
    };
    readonly own?: ReadonlyArray<Delivery>;
    readonly delivered?: {
      readonly items: ReadonlyArray<Delivery>;
      readonly next: null;
    };
    readonly routing?: typeof connected;
    readonly mail?: boolean;
  } = {},
  overrides: Partial<Props> = {},
) =>
  Effect.map(HtmlScene.make(SetupPageNoDeps, props(overrides)), (s) => {
    const newest = given.newest ?? none;
    s.loaded("newest", newest)
      .loaded("delivered", given.delivered ?? none)
      .loaded("routing", given.routing ?? nothingRouted);
    if (!sampled(props(overrides).route)) {
      s.loaded("latest", given.latest ?? none);
    } else if (newest.items.length > 0) {
      s.loaded("own", given.own ?? []);
    }
    if (props(overrides).signIn) {
      s.loaded("methods", { mail: given.mail ?? false, passkeys: false });
    }
    return s;
  });

const choose = (provider: string) =>
  AppRoute.Setup({
    params: { environmentId },
    search: { way: "provider", provider },
  });
const sample = AppRoute.Setup({
  params: { environmentId },
  search: { way: "curl" },
});
const step = (id: string) => Locator.attr("data-step", id);
const status = (id: string) =>
  Locator.inside(step(id), HtmlLocator.role("status"));
const commands = Locator.inside(
  Locator.attr("data-slot", "command"),
  Locator.tag("pre"),
);

describe("Get started", () => {
  it.effect(
    "a fresh workspace does not flash unrelated sample steps while loading",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          SetupPageNoDeps,
          props({ signIn: false }),
        );
        s.expect(Locator.attr("data-slot", "loading")).toExist();
        s.expect(Locator.attr("data-step")).toBeAbsent();
        s.loaded("latest", none)
          .loaded("newest", none)
          .loaded("delivered", none)
          .loaded("routing", nothingRouted);
        s.expect(Locator.attr("data-slot", "loading")).toBeAbsent();
        s.expect(
          HtmlLocator.role("heading", { name: "Connect your first webhook" }),
        ).toExist();
      }),
  );

  it.effect(
    "reads the newest request, delivery and delivered one, each a list of one",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const args = (name: string) =>
          s.queryInfo.find((query) => query.name === name)?.args;
        expect(args("newest")).toEqual({
          environmentId,
          since: "all",
          limit: 1,
        });
        expect(args("latest")).toEqual({
          environmentId,
          since: "all",
          limit: 1,
        });
        expect(args("delivered")).toEqual(deliveredArgs(environmentId));
        expect(args("delivered")).toMatchObject({ status: "delivered" });
        // Provider setup reads no request's own deliveries.
        expect(args("own")).toBeUndefined();
      }),
  );

  it.effect(
    "an example reads hello's newest request and that request's own deliveries",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          { newest: page(hello({ eventType: "hello.sent" })) },
          { route: sample },
        );
        const args = (name: string) =>
          s.queryInfo.find((query) => query.name === name)?.args;
        expect(args("newest")).toEqual({
          environmentId,
          since: "all",
          limit: 1,
          source: "hello",
        });
        expect(args("own")).toEqual({ environmentId, requestId: requestId(1) });
        // Not the environment's newest delivery, which can be another's.
        expect(args("latest")).toBeUndefined();
      }),
  );

  it.effect(
    "the curl example waits for the request before asking for an app URL",
    () =>
      Effect.gen(function* () {
        const s = yield* open({}, { route: sample });
        s.expect(
          HtmlLocator.role("heading", { name: "Get started" }),
        ).toExist();
        s.expect(commands).toHaveText(
          /curl -X POST 'https:\/\/in\.acme\.test\/in\/k3v8q2x9\/hello'/,
        );
        s.expect(status("send")).toHaveText("Waiting for a webhook…");
        s.expect(step("connect")).toHaveAttribute("data-upcoming", "true");
        s.expect(step("deliver")).toHaveAttribute("data-upcoming", "true");
        // No control is drawn before its step is reached.
        expect(Scene.children(s.view, ConnectForm)).toEqual([]);
        s.expect(step("listen")).toBeAbsent();
      }),
  );

  it.effect(
    "a webhook came: the step is done and names it, and the form is next",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          {
            newest: page(hello({ eventType: "hello.sent" })),
          },
          { route: sample },
        );
        s.expect(step("send")).toHaveAttribute("data-done", "true");
        s.expect(
          Locator.inside(
            step("send"),
            Locator.attr("data-slot", "newest-request"),
          ),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(1)}`,
        );
        s.expect(step("send")).toHaveText(/hello\.sent/);
        s.expect(
          HtmlLocator.role("button", { name: "Send another" }),
        ).toExist();
        // Its control is folded once done.
        s.expect(commands).toHaveCount(0);

        const [form] = Scene.children(s.view, ConnectForm);
        expect(form?.props).toEqual({
          environmentId,
          source: "hello",
          via: null,
          destinations: [],
          pushed: true,
        });
      }),
  );

  it.effect("a request whose path named no source: the form asks for one", () =>
    Effect.gen(function* () {
      const s = yield* open({ newest: page(hello({ source: null })) });
      expect(formProps(s.view)?.source).toBeNull();
    }),
  );

  it.effect(
    "a webhook from a source routing does not connect: connecting is to do",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          newest: page(hello({ source: "stripe", path: "/stripe" })),
          latest: page(delivered),
          delivered: page(delivered),
          routing: connected,
        });
        s.expect(step("connect")).toHaveAttribute("data-done", "false");
        expect(formProps(s.view)?.source).toBe("stripe");
        // The address it already sends to is reused by name, not added twice.
        expect(formProps(s.view)?.destinations).toEqual([
          { name: "app", url: "https://example.com/webhooks" },
        ]);
      }),
  );

  it.effect(
    "a source with its own verification keeps it when adding the first destination",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          newest: page(hello({ source: "orders" })),
          routing: routing({
            sources: { orders: { verify: "svix" } },
            destinations: {},
            connections: [],
          }),
        });
        expect(formProps(s.view)?.source).toBe("orders");
        expect(formProps(s.view)?.verify).toBeUndefined();
      }),
  );

  it.effect("connected: where to, and waiting for a delivery", () =>
    Effect.gen(function* () {
      const s = yield* open({ newest: page(hello()), routing: connected });
      s.expect(step("connect")).toHaveAttribute("data-done", "true");
      s.expect(Locator.attr("data-slot", "connection")).toHaveText(
        /hello.*app.*https:\/\/example\.com\/webhooks/,
      );
      s.expect(
        HtmlLocator.role("button", { name: "Add destination" }),
      ).toExist();
      s.expect(status("deliver")).toHaveText("Waiting for a delivery…");
      expect(Scene.children(s.view, ConnectForm)).toEqual([]);
    }),
  );

  it.effect(
    "asked for the picker (Webhooks' Connect provider), it opens on it however far the environment has come, and asks nothing on load",
    () =>
      Effect.gen(function* () {
        const done = {
          newest: page(hello()),
          routing: connected,
          latest: page(delivered),
          delivered: page(delivered),
        };
        const picking = yield* open(done, {
          route: AppRoute.Setup({
            params: { environmentId },
            search: { way: "provider" },
          }),
        });
        picking.expect(Locator.attr("data-slot", "provider-picker")).toExist();
        picking.expect(Locator.attr("data-step")).toBeAbsent();
        picking
          .expect(HtmlLocator.role("link", { name: "Stripe" }))
          .toHaveAttribute(
            "href",
            `/env/${environmentId}/setup?provider=stripe`,
          );
        // Opening it sends, connects and replays nothing.
        expect(picking.pending).toEqual([]);

        // With no way in the address, it goes on from where it is: the
        // steps of its first webhook, all done.
        const guided = yield* open(done);
        guided
          .expect(Locator.attr("data-slot", "provider-picker"))
          .toBeAbsent();
        guided.expect(step("deliver")).toHaveAttribute("data-done", "true");
      }),
  );

  it.effect(
    "delivered: what the app answered, its timeline, and every step done",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          newest: page(hello()),
          routing: connected,
          latest: page(delivered),
          delivered: page(delivered),
        });
        for (const id of ["send", "connect", "deliver"]) {
          s.expect(step(id)).toHaveAttribute("data-done", "true");
        }
        s.expect(Locator.attr("data-slot", "latest-delivery")).toHaveText(
          /200 OK · 84 ms/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "Open timeline" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(1)}`,
        );
      }),
  );

  it.effect(
    "a delivery failing: what the app answered, and that it is retrying",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          newest: page(hello()),
          routing: connected,
          latest: page(
            delivery(1, {
              destination: "app",
              status: "pending",
              attemptCount: 1,
              lastOutcome: "Responded",
              responseStatus: 503,
              readyAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
            }),
          ),
        });
        s.expect(step("deliver")).toHaveAttribute("data-done", "false");
        s.expect(status("deliver")).toHaveText(
          /503 Service Unavailable · Retrying, next attempt in 4 min/,
        );
      }),
  );

  it.effect(
    "next: where to go after, and the team only where mail is sent",
    () =>
      Effect.gen(function* () {
        const done = {
          newest: page(hello()),
          latest: page(delivered),
          delivered: page(delivered),
          routing: connected,
        };
        // Nothing of it before the steps before it are done.
        const before = yield* open({ newest: page(hello()) });
        before.expect(Locator.attr("data-slot", "next")).toBeAbsent();

        const s = yield* open(done);
        const next = Locator.attr("data-slot", "next");
        s.expect(
          Locator.inside(
            next,
            HtmlLocator.role("link", { name: "Verify signatures" }),
          ),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/hello`);
        s.expect(
          Locator.inside(
            next,
            HtmlLocator.role("link", { name: "Set up alerts" }),
          ),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/settings?section=alerts`,
        );
        s.expect(
          Locator.inside(
            next,
            HtmlLocator.role("link", { name: "Invite your team" }),
          ),
        ).toBeAbsent();

        const withMail = yield* open({ ...done, mail: true });
        withMail
          .expect(HtmlLocator.role("link", { name: "Invite your team" }))
          .toHaveAttribute(
            "href",
            `/env/${environmentId}/settings?section=members`,
          );
      }),
  );
});

describe("Get started on a local environment", () => {
  const mineId = EnvironmentId.EnvironmentId.make(
    "env_01JDK3V8Q2Z5X7W9B4N6M0R1TF",
  );
  const hosted = {
    signIn: true,
    slug: "m1n3k0ca1abc",
    machine: null,
    api: "https://api.acme.test",
  };

  it.effect(
    "a member's own, hosted: the destination through the machine, and the commands that start it",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          { newest: page(hello()) },
          {
            route: AppRoute.Setup({ params: { environmentId: mineId } }),
            local: hosted,
          },
        );
        s.loaded("presence", presence(null));
        expect(formProps(s.view)?.via).toBe("listen");
        s.expect(step("listen")).toHaveAttribute("data-upcoming", "true");

        const listening = yield* open(
          { newest: page(hello()), routing: viaListen },
          {
            route: AppRoute.Setup({ params: { environmentId: mineId } }),
            local: hosted,
          },
        );
        listening.loaded("presence", presence(null));
        listening
          .expect(Locator.inside(step("listen"), commands))
          .toHaveCount(3);
        for (const [id, command] of [
          ["login", "dh login --api-url https://api.acme.test"],
          ["use", "dh use m1n3k0ca1abc"],
          ["listen", "dh listen"],
        ] as const) {
          listening
            .expect(Locator.inside(Locator.attr("data-command", id), commands))
            .toHaveText(command);
        }
        listening
          .expect(status("listen"))
          .toHaveText("Waiting for your machine…");
      }),
  );

  it.effect(
    "a machine online: that step is done, and the delivery is next",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          { newest: page(hello()), routing: viaListen },
          {
            route: AppRoute.Setup({ params: { environmentId: mineId } }),
            local: hosted,
          },
        );
        s.loaded("presence", presence({ machine: "desk", online: true }));
        s.expect(step("listen")).toHaveAttribute("data-done", "true");
        s.expect(step("listen")).toHaveText(/desk/);
        s.expect(status("deliver")).toHaveText("Waiting for a delivery…");
      }),
  );

  it.effect(
    "sign-in off: the plain form, and the machine's commands only once routing sends through one",
    () =>
      Effect.gen(function* () {
        const local = {
          signIn: false,
          slug: "local",
          machine: null,
          api: null,
        };
        const route = AppRoute.Setup({
          params: { environmentId: EnvironmentId.local },
        });
        const direct = yield* open(
          { newest: page(hello()) },
          { route, signIn: false, local },
        );
        direct.loaded("presence", presence(null));
        expect(formProps(direct.view)?.via).toBe(null);
        direct.expect(step("listen")).toBeAbsent();
        // No members, so no team to invite.
        direct
          .expect(HtmlLocator.role("link", { name: "Invite your team" }))
          .toBeAbsent();

        const through = yield* open(
          { newest: page(hello()), routing: viaListen },
          { route, signIn: false, local },
        );
        through.loaded("presence", presence(null));
        through
          .expect(Locator.inside(step("listen"), commands))
          .toHaveText("dh listen --local");
      }),
  );
});

describe("sending the first webhook", () => {
  it.effect(
    "a fresh workspace starts with a sender and keeps examples separate",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.expect(
          HtmlLocator.role("heading", { name: "Connect your first webhook" }),
        ).toExist();
        for (const name of ["Polar", "GitHub", "Stripe", "Other provider"]) {
          s.expect(HtmlLocator.role("link", { name })).toExist();
        }
        s.expect(
          HtmlLocator.role("link", { name: "Test event" }),
        ).toHaveAttribute("href", `/env/${environmentId}/setup?way=test`);
        s.expect(HtmlLocator.role("link", { name: "curl" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/setup?way=curl`,
        );
        s.expect(commands).toHaveCount(0);
        expect(Scene.children(s.view, ConnectForm)).toEqual([]);
      }),
  );

  it.effect(
    "Polar starts protected setup with the configured OAuth app, without displaying an unsecured address",
    () =>
      Effect.gen(function* () {
        const s = yield* open({}, { route: choose("polar") });
        s.loaded(
          "providers",
          catalogue.map((item) => ({
            ...item,
            oauth: item.name === "polar" ? ["polar-sandbox" as const] : [],
          })),
        );
        expect(Scene.children(s.view, ProviderForm)[0]?.props).toMatchObject({
          provider: "polar",
          environmentId,
          oauth: ["polar-sandbox"],
          via: null,
        });
        s.expect(commands).toHaveCount(0);
        s.click(
          HtmlLocator.role("button", { name: "Copy agent prompt" }),
        ).expectExact(CopyAgentPrompt);
        expect(s.pending[0]?.command.args).toMatchObject({ source: "polar" });
        s.resolve(
          CopyAgentPrompt,
          SetupPageMessage.CompletedCopyPrompt({ copied: false }),
        );
      }),
  );

  it.effect(
    "Stripe enables sender verification in the same write as its destination",
    () =>
      Effect.gen(function* () {
        const s = yield* open({}, { route: choose("stripe") });
        expect(formProps(s.view)).toMatchObject({
          source: null,
          verify: "stripe",
          environmentId,
        });
        s.expect(commands).toHaveCount(0);
      }),
  );

  it.effect(
    "a partially connected sender can be finished without creating a second route",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ routing: connected });
        s.expect(HtmlLocator.role("link", { name: "hello" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/sources/hello`,
        );
      }),
  );

  it.effect(
    "a synthetic event is visibly distinct from a provider request",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ newest: page(hello({ test: true })) });
        s.expect(
          Locator.inside(step("send"), Locator.attr("data-slot", "test-event")),
        ).toHaveText(/Test/);
      }),
  );

  it.effect(
    "an invalid signature shows how to fix it instead of waiting for a delivery that cannot happen",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          newest: page(hello({ verification: verdict(failures.NoMatch) })),
          routing: connected,
        });
        s.expect(Locator.attr("data-verdict", "held")).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "Review verification" }),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/hello`);
        s.expect(Locator.text("Waiting for a delivery…")).toBeAbsent();
      }),
  );

  it.effect(
    "a test event: sent to hello, and why it was not when it was not",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          {},
          {
            route: AppRoute.Setup({
              params: { environmentId },
              search: { way: "test" },
            }),
          },
        );
        s.click(
          HtmlLocator.role("button", { name: "Send test event" }),
        ).expectExact(SendFirstTestEvent);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "hello",
          pushed: true,
        });
        s.resolve(
          SendFirstTestEvent,
          SetupPageMessage.FailedSendTestEvent({
            message: "This environment is suspended.",
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "This environment is suspended.",
        );
      }),
  );

  it.effect(
    "a provider being set up stays selected when an unrelated webhook arrives",
    () =>
      Effect.gen(function* () {
        const s = yield* open({}, { route: choose("stripe") });
        s.loaded("newest", page(hello({ source: "github" })));
        expect(formProps(s.view)).toMatchObject({
          source: null,
          verify: "stripe",
        });
        s.expect(Locator.attr("data-slot", "latest-delivery")).toBeAbsent();
      }),
  );

  it.effect("a different request's delivery cannot complete this setup", () =>
    Effect.gen(function* () {
      const s = yield* open({
        newest: page(
          request(2, {
            source: "hello",
            deliveries: { pending: 0, delivered: 0, failed: 0 },
          }),
        ),
        latest: page(delivered),
        delivered: page(delivered),
        routing: connected,
      });
      s.expect(step("deliver")).toHaveAttribute("data-done", "false");
      s.expect(Locator.attr("data-slot", "latest-delivery")).toBeAbsent();
    }),
  );

  it.effect(
    "a named custom provider opens a choice of signature check, and an invalid deep link selects nothing",
    () =>
      Effect.gen(function* () {
        const named = yield* open({}, { route: choose("other") });
        expect(formProps(named.view)).toMatchObject({
          source: null,
          verify: "choose",
        });
        const invalid = yield* open({}, { route: choose("invalid-provider") });
        invalid.expect(Locator.attr("data-slot", "provider-picker")).toExist();
        expect(formProps(invalid.view)).toBeUndefined();
      }),
  );

  it.effect(
    "a done step opened again shows its control, and the newest once",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ newest: page(hello()) }, { route: sample });
        s.click(HtmlLocator.role("button", { name: "Send another" }));
        s.expect(Locator.inside(step("send"), commands)).toHaveCount(1);
        s.expect(
          Locator.inside(
            status("send"),
            Locator.attr("data-slot", "newest-request"),
          ),
        ).toHaveCount(1);
        s.expect(
          Locator.inside(
            step("send"),
            Locator.attr("data-slot", "newest-request"),
          ),
        ).toHaveCount(1);
        s.expect(
          HtmlLocator.role("button", { name: "Send another" }),
        ).toBeAbsent();
      }),
  );
});

describe("fixing a failed first delivery", () => {
  const failed = delivery(1, {
    source: "hello",
    destination: "app",
    status: "failed",
    responseStatus: 503,
  });
  const details = {
    environmentId,
    requestId: failed.requestId,
    deliveryId: failed.id,
    // As shown: the environment replays it only if it still is.
    attempts: failed.attemptCount,
  };
  const replay = HtmlLocator.role("button", { name: "Replay delivery" });
  const confirm = HtmlLocator.role("button", { name: "Confirm replay" });
  it.effect(
    "only offers the failed delivery that belongs to the request on screen",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          newest: page(hello()),
          latest: page(failed),
          routing: connected,
        });
        const found = Scene.children(s.view, SetupReplay);
        expect(found.map((child) => child.props)).toEqual([
          { ...details, destination: "app" },
        ]);
        expect(found[0]?.key).toBe(failed.id);
        s.loaded("newest", page(request(2, { source: "hello" })));
        expect(Scene.children(s.view, SetupReplay)).toHaveLength(0);
        s.loaded("newest", page(hello())).loaded("latest", page(delivered));
        expect(Scene.children(s.view, SetupReplay)).toHaveLength(0);
      }),
  );
  it.effect(
    "an example offers its own failed delivery, whatever was delivered since",
    () =>
      Effect.gen(function* () {
        const sent = hello({
          eventType: "hello.sent",
          deliveries: { pending: 0, delivered: 0, failed: 1 },
        });
        // Another source's request, delivered after the example's failed.
        const elsewhere = delivery(2, {
          source: "github",
          destination: "app",
          status: "delivered",
          responseStatus: 200,
        });
        const s = yield* open(
          {
            newest: page(sent),
            own: [failed],
            delivered: page(elsewhere),
            routing: connected,
          },
          { route: sample },
        );
        expect(
          Scene.children(s.view, SetupReplay).map((child) => child.props),
        ).toEqual([{ ...details, destination: "app" }]);
        s.expect(Locator.attr("data-slot", "latest-delivery")).toHaveText(
          /503/,
        );
        // A read answering for another request is not this one's.
        s.loaded("own", [elsewhere]);
        expect(Scene.children(s.view, SetupReplay)).toHaveLength(0);
        s.expect(status("deliver")).toHaveText("Waiting for a delivery…");
      }),
  );
  it.effect("a later failure cannot replace the attempt being confirmed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SetupReplayNoDeps, {
        ...details,
        destination: "app",
      });
      s.click(replay).expectExact(PlanRetry);
      s.resolve(
        PlanRetry,
        ReplayMessage.Planned({ plan: deliveryReplayPlan(failed) }),
      );
      s.resolve(HtmlCommand.Focus, { found: true });
      s.props((props) => ({ ...props, attempts: details.attempts + 1 }));
      s.click(confirm).expectNone();
      s.expect(confirm).toBeAbsent();
      s.expect(HtmlLocator.role("alert")).toHaveText(/delivery changed/);
    }),
  );
  it.effect(
    "confirms a single delivery, supports cancel and explains a failed replay",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SetupReplayNoDeps, {
          ...details,
          destination: "app",
        });
        const plan = deliveryReplayPlan(failed);
        s.click(replay).expectExact(PlanRetry);
        s.resolve(PlanRetry, ReplayMessage.Planned({ plan }));
        s.resolve(HtmlCommand.Focus, { found: true });
        s.expect(confirm).toExist();
        const said = Locator.attr("data-slot", "replay-question");
        s.expect(said).toHaveText(/Sent to https:\/\/app\.example\.com/);
        s.expect(said).toHaveText(/Your app may repeat an action\./);
        s.expect(Locator.text(details.environmentId)).toExist();
        s.click(HtmlLocator.role("button", { name: "Cancel" })).expectNone();
        s.expect(confirm).toBeAbsent();
        s.click(replay).expectExact(PlanRetry);
        s.resolve(PlanRetry, ReplayMessage.Planned({ plan }));
        s.resolve(HtmlCommand.Focus, { found: true });
        s.click(confirm).expectExact(RetryDelivery);
        expect(s.pending[0]?.command.args).toEqual({
          ...details,
          routingVersion: plan.routingVersion,
        });
        s.resolve(
          RetryDelivery,
          ReplayMessage.Failed({ message: "Already retrying." }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText("Already retrying.");
        s.expect(replay).toExist();
      }),
  );
});

describe("replaying once connected", () => {
  const connect = SetupPageMessage.Connected({
    source: "hello",
    destination: "app",
    url: "https://example.com/webhooks",
  });

  it.effect(
    "a name alone never opts a provider or another event into unchecked sample delivery",
    () =>
      Effect.gen(function* () {
        const test = AppRoute.Setup({
          params: { environmentId },
          search: { way: "test" },
        });
        for (const [route, message] of [
          [
            AppRoute.Setup({ params: { environmentId } }),
            hello({ eventType: "hello.sent" }),
          ],
          [sample, hello({ eventType: "invoice.paid" })],
          [test, hello({ eventType: "durablehooks.test", test: false })],
        ] as const) {
          const s = yield* open({ newest: page(message) }, { route });
          expect(formProps(s.view)?.verify).toBe("choose");
          // Even a stale form completion cannot forward a different event.
          const story = yield* Story.make(SetupPageNoDeps, props({ route }));
          story
            .loaded("newest", page(message))
            .loaded("delivered", none)
            .loaded("routing", nothingRouted)
            .loaded("methods", { mail: false, passkeys: false });
          if (sampled(route)) {
            story.loaded("own", []);
          } else {
            story.loaded("latest", none);
          }
          story.send(connect).expectNone();
        }
        const s = yield* open(
          {
            newest: page(hello({ test: true, eventType: "durablehooks.test" })),
          },
          { route: test },
        );
        expect(formProps(s.view)?.verify).toBeUndefined();
        s.childEmit(
          ConnectForm,
          "connect:hello",
          ConnectFormEvents.Connected({
            source: "hello",
            destination: "app",
            url: "https://example.com/webhooks",
          }),
        ).expectExact(ReplayFirstRequest);
        s.resolve(ReplayFirstRequest, SetupPageMessage.SucceededReplay());
      }),
  );

  it.effect("replays the newest request, when nothing was delivered yet", () =>
    Effect.gen(function* () {
      const s = yield* open(
        { newest: page(hello({ eventType: "hello.sent" })) },
        { route: sample },
      );
      s.childEmit(
        ConnectForm,
        "connect:hello",
        ConnectFormEvents.Connected({
          source: "hello",
          destination: "app",
          url: "https://example.com/webhooks",
        }),
      ).expectExact(ReplayFirstRequest);
      expect(s.pending[0]?.command.args).toEqual({
        environmentId,
        requestId: requestId(1),
        destination: "app",
        pushed: true,
      });
      s.resolve(
        ReplayFirstRequest,
        SetupPageMessage.FailedReplay({ message: "Nothing answered." }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText("Nothing answered.");
    }),
  );

  describe("while the example's own deliveries are read", () => {
    const sent = hello({ eventType: "hello.sent" });
    const connected_ = ConnectFormEvents.Connected({
      source: "hello",
      destination: "app",
      url: "https://example.com/webhooks",
    });
    const guard = Locator.attr("data-slot", "connect-guard");
    const unreachable = new Failure({
      reason: "unreachable",
      message: "Durablehooks could not be reached. Try again.",
    });
    const tryAgain = HtmlLocator.role("button", { name: "Try again" });
    /** Another source's request, delivered after the example arrived. */
    const elsewhere = delivery(2, {
      source: "github",
      destination: "app",
      status: "delivered",
      responseStatus: 200,
    });
    /** The example on screen, its own deliveries not read yet. */
    const reading = () =>
      Effect.map(
        HtmlScene.make(SetupPageNoDeps, props({ route: sample })),
        (s) =>
          s
            .loaded("newest", page(sent))
            .loaded("delivered", none)
            .loaded("routing", nothingRouted)
            .loaded("methods", { mail: false, passkeys: false })
            .keepPending("own"),
      );

    it.effect("its form cannot be sent until they are read", () =>
      Effect.gen(function* () {
        const s = yield* reading();
        expect(formProps(s.view)).toBeDefined();
        s.expect(guard).toHaveAttribute("disabled");
        s.expect(status("connect")).toHaveText("Checking this webhook…");
        s.loaded("own", []);
        s.expect(guard).toHaveAttribute("disabled", false);
        s.expect(status("connect")).toBeAbsent();
        s.childEmit(ConnectForm, "connect:hello", connected_).expectExact(
          ReplayFirstRequest,
        );
        s.resolve(ReplayFirstRequest, SetupPageMessage.SucceededReplay());
      }),
    );

    it.effect(
      "a read that failed is said, keeps the form shut and is read again on request",
      () =>
        Effect.gen(function* () {
          const s = yield* reading();
          s.loadFailed("own", unreachable);
          s.expect(guard).toHaveAttribute("disabled");
          s.expect(
            Locator.inside(step("connect"), HtmlLocator.role("alert")),
          ).toHaveText(/could not be reached/);
          s.click(tryAgain).expectExact(ReadOwnDeliveriesAgain);
          expect(s.pending[0]?.command.args).toEqual({
            environmentId,
            requestId: requestId(1),
          });
          s.resolve(ReadOwnDeliveriesAgain, Component.noop);
          // Read again: checking, not failed, until it answers.
          s.loadFailed("own", unreachable, { waiting: true });
          s.expect(tryAgain).toBeAbsent();
          s.expect(status("connect")).toHaveText("Checking this webhook…");
          s.loaded("own", []);
          s.expect(guard).toHaveAttribute("disabled", false);
          s.expect(tryAgain).toBeAbsent();
        }),
    );

    it.effect(
      "a connection made before they answer replays once they say none, and only once",
      () =>
        Effect.gen(function* () {
          const s = yield* reading();
          s.childEmit(ConnectForm, "connect:hello", connected_).expectNone();
          // A later, unrelated success neither replays nor hides the example.
          s.loaded("routing", connected).loaded("delivered", page(elsewhere));
          s.expect(Locator.attr("data-slot", "newest-request")).toExist();
          s.expect(status("deliver")).toHaveText("Waiting for a delivery…");
          s.loaded("own", []).expectExact(ReplayFirstRequest);
          expect(s.pending[0]?.command.args).toEqual({
            environmentId,
            requestId: requestId(1),
            destination: "app",
            pushed: true,
          });
          s.resolve(ReplayFirstRequest, SetupPageMessage.SucceededReplay());
          s.loaded("own", []).expectNone();
        }),
    );

    it.effect("not once they show a delivery of its own", () =>
      Effect.gen(function* () {
        const s = yield* reading();
        s.childEmit(ConnectForm, "connect:hello", connected_).expectNone();
        s.loaded("own", [delivered]).expectNone();
        s.loaded("own", []).expectNone();
      }),
    );

    it.effect(
      "a read that fails after connecting is said under the steps, and replays once read",
      () =>
        Effect.gen(function* () {
          const s = yield* reading();
          s.childEmit(ConnectForm, "connect:hello", connected_).expectNone();
          s.loaded("routing", connected);
          s.loadFailed("own", unreachable).expectNone();
          s.expect(Locator.attr("data-slot", "own-unread")).toHaveText(
            /could not be reached/,
          );
          s.click(tryAgain).expectExact(ReadOwnDeliveriesAgain);
          s.resolve(ReadOwnDeliveriesAgain, Component.noop);
          s.loaded("own", []).expectExact(ReplayFirstRequest);
          s.resolve(ReplayFirstRequest, SetupPageMessage.SucceededReplay());
          s.expect(Locator.attr("data-slot", "own-unread")).toBeAbsent();
        }),
    );

    it.effect(
      "a provider's or another event's form is never held for them",
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(
            SetupPageNoDeps,
            props({ route: sample }),
          );
          s.loaded("newest", page(hello({ eventType: "invoice.paid" })))
            .loaded("delivered", none)
            .loaded("routing", nothingRouted)
            .loaded("methods", { mail: false, passkeys: false })
            .keepPending("own");
          expect(formProps(s.view)?.verify).toBe("choose");
          s.expect(guard).toHaveAttribute("disabled", false);
          s.expect(status("connect")).toBeAbsent();
        }),
    );
  });

  it.effect(
    "never replay a sample its count says was delivered, before its own deliveries say so",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(
          SetupPageNoDeps,
          props({ route: sample }),
        );
        story
          .loaded(
            "newest",
            page(
              request(2, {
                source: "hello",
                eventType: "hello.sent",
                deliveries: { pending: 0, delivered: 1, failed: 0 },
              }),
            ),
          )
          .loaded("own", [])
          .loaded("delivered", page(delivered))
          .loaded("routing", connected)
          .loaded("methods", { mail: false, passkeys: false })
          .send(connect)
          .expectNone();
      }),
  );

  it.effect(
    "replays a request with no delivery of its own, whatever was delivered before",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(
          SetupPageNoDeps,
          props({ route: sample }),
        );
        story
          .loaded(
            "newest",
            page(
              request(2, {
                source: "hello",
                eventType: "hello.sent",
                deliveries: { pending: 0, delivered: 0, failed: 0 },
              }),
            ),
          )
          .loaded("own", [])
          .loaded("delivered", page(delivered))
          .loaded("routing", connected)
          .loaded("methods", { mail: false, passkeys: false })
          .send(connect)
          .expectExact(ReplayFirstRequest);
        expect(story.pending[0]?.command.args).toMatchObject({
          requestId: requestId(2),
        });
        story.resolve(ReplayFirstRequest, SetupPageMessage.SucceededReplay());
      }),
  );

  it.effect(
    "not a request that has a delivery, a held request, or another source's",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(
          SetupPageNoDeps,
          props({ route: sample }),
        );
        story
          .loaded("newest", page(hello({ eventType: "hello.sent" })))
          .loaded("own", [delivered])
          .loaded("delivered", page(delivered))
          .loaded("routing", connected)
          .loaded("methods", { mail: false, passkeys: false })
          .send(connect)
          .expectNone();

        const held = yield* Story.make(
          SetupPageNoDeps,
          props({ route: sample }),
        );
        held
          .loaded(
            "newest",
            page(
              hello({
                eventType: "hello.sent",
                verification: verdict(failures.NoMatch),
              }),
            ),
          )
          .loaded("own", [])
          .loaded("delivered", none)
          .loaded("routing", connected)
          .loaded("methods", { mail: false, passkeys: false });
        held.send(connect).expectNone();

        const other = yield* Story.make(
          SetupPageNoDeps,
          props({ route: sample }),
        );
        other
          .loaded("newest", page(hello({ source: "stripe" })))
          .loaded("own", [])
          .loaded("delivered", none)
          .loaded("routing", connected)
          .loaded("methods", { mail: false, passkeys: false })
          .send(connect)
          .expectNone();
      }),
  );
});

describe("the agent prompt", () => {
  it.effect(
    "copies the brief without the ingest address and confirms it for a moment",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ newest: page(hello()) });
        s.click(
          HtmlLocator.role("button", { name: "Copy agent prompt" }),
        ).expectExact(CopyAgentPrompt);
        expect(s.pending[0]?.command.args).toEqual({});
        s.resolve(
          CopyAgentPrompt,
          SetupPageMessage.CompletedCopyPrompt({ copied: true }),
        ).expectExact(ResetPromptCopied);
        s.expect(HtmlLocator.role("button", { name: "Copied" })).toExist();
        s.resolve(ResetPromptCopied, SetupPageMessage.CompletedPromptReset());
        s.expect(
          HtmlLocator.role("button", { name: "Copy agent prompt" }),
        ).toExist();
      }),
  );
});

describe("the form that connects", () => {
  const formProps = {
    environmentId,
    source: "hello",
    via: null,
    destinations: [],
    pushed: true,
  } as const;
  const submit = { source: "", url: " https://example.com/webhooks " };
  const verifyWith = HtmlLocator.role("combobox", { name: "Verify with" });

  it.effect(
    "a new source with a check is created, and says webhooks are held until its secret is set",
    () =>
      Effect.gen(function* () {
        const created = yield* HtmlScene.make(ConnectFormNoDeps, {
          ...formProps,
          source: null,
          verify: "stripe",
        });
        created
          .expect(HtmlLocator.role("button", { name: "Create source" }))
          .toExist();
        created
          .expect(
            Locator.text("Webhooks are held until you set the signing secret."),
          )
          .toExist();

        const routed = yield* HtmlScene.make(ConnectFormNoDeps, formProps);
        routed
          .expect(HtmlLocator.role("button", { name: "Connect" }))
          .toExist();
        routed
          .expect(
            Locator.text("Webhooks are held until you set the signing secret."),
          )
          .toBeAbsent();
      }),
  );

  it.effect(
    "a known provider requires its own scheme even if the source is renamed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConnectFormNoDeps, {
          ...formProps,
          source: null,
          verify: "stripe",
        });
        s.expect(Locator.attr("name", "source")).toHaveAttribute(
          "value",
          "stripe",
        );
        s.fire(Locator.attr("data-slot", "connect-form"), "submit", {
          entries: [
            ["source", "billing"],
            ["url", submit.url],
            ["verify", "unsigned"],
          ],
        }).expectExact(ConnectDestination);
        const args = s.pending[0]?.command.args;
        expect(args).toMatchObject({ source: "billing", verify: "stripe" });
        s.resolve(
          ConnectDestination,
          ConnectFormMessage.SucceededConnect({
            source: "billing",
            destination: "app",
            url: submit.url.trim(),
            verify: "stripe",
          }),
        ).emitted(
          ConnectFormEvents.Connected({
            source: "billing",
            destination: "app",
            url: submit.url.trim(),
            verify: "stripe",
          }),
        );
      }),
  );

  it.effect("an unfamiliar provider needs an explicit signature choice", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConnectFormNoDeps, {
        ...formProps,
        source: null,
        verify: "choose",
      });
      s.expect(Locator.attr("name", "verify")).toHaveAttribute("required", "");
      s.expect(Locator.attr("name", "verify")).toHaveAttribute("value", "");
      s.expect(verifyWith).toHaveText("Choose…");
      s.expect(Locator.text("Existing checks stay in place")).toExist();
      for (const option of ["", "typo", "standard-webhooks"]) {
        s.fire(Locator.attr("data-slot", "connect-form"), "submit", {
          entries: [
            ["url", submit.url],
            ["source", "custom"],
            ["verify", option],
          ],
        });
        if (option === "standard-webhooks") {
          expect(s.pending[0]?.command.args).toMatchObject({ verify: option });
          s.resolve(
            ConnectDestination,
            ConnectFormMessage.FailedConnect({
              field: "form",
              message: "Unavailable.",
            }),
          );
        } else {
          expect(s.pending).toHaveLength(0);
          s.expect(HtmlLocator.role("alert")).toHaveText(/Choose/);
        }
      }
    }),
  );

  it.effect(
    "the check is picked from a list of every preset and no check, and can be changed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConnectFormNoDeps, {
          ...formProps,
          source: null,
          verify: "choose",
        });
        s.expect(verifyWith).toHaveAttribute("aria-required", "true");
        // A press opens the list and never sends the form.
        s.expect(verifyWith).toHaveAttribute("type", "button");
        s.expect(HtmlLocator.role("option")).toBeAbsent();

        s.childEmit(Select, SelectEvents.RequestedOpen({ reason: "none" }));
        s.expect(verifyWith).toHaveAttribute("aria-expanded", "true");
        s.expect(HtmlLocator.role("option")).toHaveCount(
          Setup.providers.length + 1,
        );
        for (const preset of Setup.providers) {
          s.expect(
            HtmlLocator.role("option", { name: preset.title }),
          ).toExist();
        }
        s.expect(
          HtmlLocator.role("option", { name: "Add no check" }),
        ).toExist();

        // Escape closes the list and keeps what was there.
        s.childEmit(
          Select,
          SelectEvents.RequestedClose({ reason: "escape-key" }),
        );
        s.expect(verifyWith).toHaveAttribute("aria-expanded", "false");
        s.expect(verifyWith).toHaveText("Choose…");

        s.childEmit(
          Select,
          SelectEvents.Picked({ value: "unsigned", reason: "item-press" }),
        );
        s.expect(verifyWith).toHaveText("Add no check");
        s.expect(Locator.attr("name", "verify")).toHaveAttribute(
          "value",
          "unsigned",
        );

        // A second pick replaces the first.
        s.childEmit(
          Select,
          SelectEvents.Picked({ value: "github", reason: "item-press" }),
        );
        s.expect(verifyWith).toHaveText("GitHub");
        s.expect(Locator.attr("name", "verify")).toHaveAttribute(
          "value",
          "github",
        );
      }),
  );

  it.effect(
    "a sender without a signature can connect after choosing the unverified option",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConnectFormNoDeps, {
          ...formProps,
          source: null,
          verify: "choose",
        });
        s.fire(Locator.attr("data-slot", "connect-form"), "submit", {
          entries: [
            ["url", submit.url],
            ["source", "custom"],
            ["verify", "unsigned"],
          ],
        }).expectExact(ConnectDestination);
        expect(s.pending[0]?.command.args).not.toHaveProperty("verify");
        s.resolve(
          ConnectDestination,
          ConnectFormMessage.FailedConnect({
            field: "form",
            message: "Unavailable.",
          }),
        );
      }),
  );

  it.effect(
    "connects the source to app at the address typed, read on submit",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConnectFormNoDeps, formProps);
        s.expect(Locator.attr("data-slot", "connect-source")).toHaveText(
          "hello",
        );
        s.fire(Locator.attr("data-slot", "connect-form"), "submit", {
          entries: [["url", submit.url]],
        }).expectExact(ConnectDestination);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "hello",
          destination: "app",
          url: "https://example.com/webhooks",
          via: null,
          existing: false,
          pushed: true,
        });
        s.resolve(
          ConnectDestination,
          ConnectFormMessage.SucceededConnect({
            source: "hello",
            destination: "app",
            url: "https://example.com/webhooks",
          }),
        ).emitted(
          ConnectFormEvents.Connected({
            source: "hello",
            destination: "app",
            url: "https://example.com/webhooks",
          }),
        );
      }),
  );

  it.effect(
    "reuses a destination at the same address; through a machine, says so",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ConnectFormNoDeps, {
          ...formProps,
          via: "listen",
          destinations: [
            { name: "app", url: "https://elsewhere.example.com" },
            { name: "laptop", url: "http://localhost:3000/webhooks" },
          ],
        });
        story
          .send(
            ConnectFormMessage.SubmittedConnect({
              source: "",
              url: "http://localhost:3000/webhooks",
            }),
          )
          .expectExact(ConnectDestination);
        expect(story.pending[0]?.command.args).toMatchObject({
          destination: "laptop",
          via: "listen",
          existing: true,
        });
        story.resolve(
          ConnectDestination,
          ConnectFormMessage.FailedConnect({ field: "form", message: "x" }),
        );
      }),
  );

  test("names a destination routing has, and sends an address only to add one", () => {
    const connecting = {
      source: "hello",
      destination: "laptop",
      url: "http://localhost:3000/webhooks",
    };
    // One routing has may be sent another way than this screen adds them:
    // named alone, it is connected to as it is.
    expect(payloadOf({ ...connecting, via: null, existing: true })).toEqual({
      source: "hello",
      destination: "laptop",
    });
    expect(payloadOf({ ...connecting, via: "listen", existing: true })).toEqual(
      { source: "hello", destination: "laptop" },
    );
    expect(
      payloadOf({ ...connecting, via: "listen", existing: false }),
    ).toEqual({ ...connecting, via: "listen" });
    expect(payloadOf({ ...connecting, via: null, existing: false })).toEqual(
      connecting,
    );
  });

  it.effect(
    "a free source is typed in, and its refusal said by its field",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConnectFormNoDeps, {
          ...formProps,
          source: null,
        });
        s.fire(Locator.attr("data-slot", "connect-form"), "submit", {
          entries: [
            ["source", "bad name"],
            ["url", "https://example.com/webhooks"],
          ],
        }).expectExact(ConnectDestination);
        expect(s.pending[0]?.command.args).toMatchObject({
          source: "bad name",
        });
        s.resolve(
          ConnectDestination,
          ConnectFormMessage.FailedConnect({
            field: "source",
            message: '"bad name" is not a source name.',
          }),
        );
        s.expect(Locator.attr("data-slot", "connect-error-source")).toHaveText(
          '"bad name" is not a source name.',
        );
        s.expect(
          HtmlLocator.role("textbox", { name: "Source" }),
        ).toHaveAttribute("aria-invalid", "true");
      }),
  );

  it.effect(
    "an address refused is said by the address, as the API words it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConnectFormNoDeps, formProps);
        s.fire(Locator.attr("data-slot", "connect-form"), "submit", {
          entries: [["url", "localhost"]],
        });
        s.resolve(
          ConnectDestination,
          ConnectFormMessage.FailedConnect({
            field: "url",
            message: "Not an http or https URL.",
          }),
        );
        s.expect(Locator.attr("data-slot", "connect-error-url")).toHaveText(
          "Not an http or https URL.",
        );
        s.expect(
          HtmlLocator.role("textbox", { name: "Destination URL" }),
        ).toHaveAttribute("aria-invalid", "true");
        expect(s.current.emitted).toEqual([]);
      }),
  );
});
