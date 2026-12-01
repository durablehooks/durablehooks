/**
 * A person's local environment in the dashboard: the rules that decide
 * whose it is, how its machine stands, what the Overview shows and the
 * exact commands it prints, as tables; the menu in each state (not made
 * yet, made and never connected, connected, connected before, another
 * member's); the bar's status; the Overview's panel in each state and with
 * sign-in off; and picking it before it exists, which makes it and opens
 * it.
 */
import { describe, expect, test } from "bun:test";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect, Schema } from "effect";
import {
  EnvironmentShellMessage,
  EnvironmentShellNoDeps,
  OpenLocal,
} from "../../src/app/components/EnvironmentShell.ts";
import * as Local from "../../src/app/domain/Local.ts";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { OverviewPageNoDeps } from "../../src/app/pages/overview/OverviewPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  activity,
  environment,
  environmentId,
  now,
  person,
  presence,
  routing,
  signedIn,
  workspace,
  sources,
} from "./fixtures.ts";

const production = environment();
const mineId = "env_01JDK3V8Q2Z5X7W9B4N6M0R1TF";
const theirsId = "env_01JDK3V8Q2Z5X7W9B4N6M0R1TG";
const machine = {
  name: "Mara's MacBook",
  connectedAt: "2026-11-27T09:00:00.000Z",
};
const mine = (overrides: { readonly machine?: typeof machine | null } = {}) =>
  environment({
    id: mineId,
    slug: "m1n3k0ca1abc",
    name: "local",
    localTo: person.id,
    ...overrides,
  });
const theirs = environment({
  id: theirsId,
  slug: "th31r5k0ca1x",
  name: "local",
  localTo: "user_2",
});
const tomas = Schema.decodeUnknownSync(Schema.toCodecJson(Member))({
  userId: "user_2",
  name: "Tomás Berg",
  email: "tomas@acme.test",
  role: "member",
  joinedAt: "2026-11-20T09:00:00.000Z",
});

const empty = activity({
  received: 0,
  receivedBefore: 0,
  delivered: 0,
  failed: 0,
  pending: 0,
  responseMillis: null,
  steps: [],
  sources: [],
  destinations: [],
});

const viaListen = routing({
  destinations: {
    app: { url: "http://localhost:3000/webhooks", via: "listen" },
    billing: { url: "https://api.acme.test/hooks" },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "github", destination: "billing" },
  ],
});

const hostedStack: Local.Stack = {
  signIn: true,
  api: "https://api.acme.test",
};
const openStack: Local.Stack = { signIn: false, api: null };
const ingest = "https://in.acme.test/in/m1n3k0ca1abc";

describe("whose a local environment is", () => {
  test.each([
    ["one the workspace shares", null, "user_1", "shared"],
    ["the person's own", "user_1", "user_1", "mine"],
    ["another member's", "user_2", "user_1", "member"],
  ] as const)("%s", (_, localTo, viewer, whose) => {
    expect(Local.whose({ localTo: localTo as never }, viewer)).toBe(whose);
  });

  test.each([
    ["by the member's name", [tomas], "Tomás Berg"],
    [
      "as someone else's while the members are not read",
      undefined,
      "another member",
    ],
    ["as someone else's for one who has left", [], "another member"],
    [
      "never by an address, even with no name",
      [{ ...tomas, name: " " }],
      "another member",
    ],
  ] as const)("another member's is named %s", (_, members, name) => {
    expect(Local.ownerName(theirs, members)).toBe(name);
  });
});

describe("how its machine stands", () => {
  const connectedAt = "2026-11-27T11:30:00.000Z";
  test.each([
    ["not known before presence answers", null, undefined, "Unknown", ""],
    ["never connected", null, presence(null), "Never", "not connected"],
    [
      "online",
      null,
      presence({ machine: "desk", online: true, connectedAt }),
      "Online",
      "online",
    ],
    [
      "connected before, as the directory remembers it",
      machine,
      presence(null),
      "Offline",
      "last connected 3h ago",
    ],
    [
      "connected and no longer heard from",
      machine,
      presence({ machine: "desk", online: false, connectedAt }),
      "Offline",
      "last connected 30m ago",
    ],
  ] as const)("%s", (_, remembered, answered, tag, words) => {
    const connection = Local.connectionOf(
      remembered === null ? null : environment({ machine: remembered }).machine,
      answered,
    );
    expect(connection._tag).toBe(tag);
    expect(Local.connectionText(now, connection)).toBe(words);
  });
});

describe("what the Overview shows", () => {
  const offline = Local.connectionOf(mine({ machine }).machine, presence(null));
  const online = Local.connectionOf(
    null,
    presence({ machine: "desk", online: true }),
  );
  const never = Local.connectionOf(null, presence(null));
  const nothingYet = routing({ destinations: {}, connections: [] });
  const direct = routing({
    destinations: {
      app: { url: "http://localhost:3000/webhooks" },
      billing: { url: "https://api.acme.test/hooks" },
    },
    connections: [
      { source: "stripe", destination: "app" },
      { source: "github", destination: "billing" },
    ],
  });
  test.each([
    [
      "the steps, alone, when nothing came",
      "mine",
      never,
      false,
      viaListen,
      { _tag: "Setup", alone: true },
    ],
    [
      "the steps above the rest once something came",
      "mine",
      never,
      true,
      viaListen,
      { _tag: "Setup", alone: false },
    ],
    [
      "the steps while routing connects nothing yet",
      "mine",
      never,
      false,
      nothingYet,
      { _tag: "Setup", alone: true },
    ],
    [
      "the steps, as before, when routing could not be read",
      "mine",
      never,
      false,
      undefined,
      { _tag: "Setup", alone: true },
    ],
    [
      "the way back for a machine connected before",
      "mine",
      offline,
      true,
      viaListen,
      { _tag: "Reconnect" },
    ],
    [
      "nothing when routing sends everything straight to its destinations",
      "mine",
      never,
      false,
      direct,
      { _tag: "None" },
    ],
    [
      "nor a way back for a machine that has nothing to send",
      "mine",
      offline,
      true,
      direct,
      { _tag: "None" },
    ],
    [
      "nothing while a machine is listening",
      "mine",
      online,
      false,
      viaListen,
      { _tag: "None" },
    ],
    [
      "nothing before presence answers",
      "mine",
      { _tag: "Unknown" },
      false,
      viaListen,
      { _tag: "None" },
    ],
    [
      "nothing on another member's",
      "member",
      never,
      false,
      viaListen,
      { _tag: "None" },
    ],
  ] as const)("%s", (_, whose, connection, received, applied, panel) => {
    expect(
      Local.panelOf({
        whose,
        connection: connection as Local.Connection,
        received,
        routing: applied,
      }),
    ).toEqual(panel);
  });
});

describe("the commands", () => {
  const commands = (stack: Local.Stack, id: string) =>
    Local.steps({
      stack,
      environment: { id, slug: "m1n3k0ca1abc" },
      ingest,
      routing: undefined,
      online: false,
    }).map((step) => [step.id, step.command]);

  test("hosted: sign in to this API, choose this environment, apply, listen", () => {
    expect(commands(hostedStack, mineId)).toEqual([
      ["login", "dh login --api-url https://api.acme.test"],
      ["use", "dh use m1n3k0ca1abc"],
      ["route", "dh apply"],
      ["listen", "dh listen"],
    ]);
  });

  test("hosted, with an API that did not say its address: plain dh login", () => {
    expect(commands({ signIn: true, api: null }, mineId)[0]).toEqual([
      "login",
      "dh login",
    ]);
  });

  test("sign-in off: no sign-in, and --local for the stack's own environment", () => {
    expect(commands(openStack, EnvironmentId.local)).toEqual([
      ["route", "dh apply --local"],
      ["listen", "dh listen --local"],
    ]);
  });

  test("sign-in off: another environment by its identifier", () => {
    expect(commands(openStack, environmentId)).toEqual([
      ["route", `dh apply --local -e ${environmentId}`],
      ["listen", `dh listen --local -e ${environmentId}`],
    ]);
  });

  test("the config sends a source through the machine, and needs nothing installed", () => {
    expect(Local.exampleConfig).toBe(
      [
        "export default {",
        "  destinations: {",
        '    app: { url: "http://localhost:3000/webhooks", via: "listen" },',
        "  },",
        '  connections: [{ source: "stripe", destination: "app" }],',
        "};",
      ].join("\n"),
    );
    expect(Local.exampleConfig).not.toContain("import");
  });

  test("routing through the machine is done, and says from where", () => {
    const [, , route] = Local.steps({
      stack: hostedStack,
      environment: { id: mineId, slug: "m1n3k0ca1abc" },
      ingest,
      routing: viaListen,
      online: false,
    });
    expect(Local.listening(viaListen)).toEqual(["app"]);
    expect(route).toMatchObject({
      id: "route",
      done: true,
      doneText: `Routing sends app through your machine, from ${ingest}/stripe.`,
    });
  });

  test("a destination through the machine that no source reaches is not done, and says what is missing", () => {
    const [, , route] = Local.steps({
      stack: hostedStack,
      environment: { id: mineId, slug: "m1n3k0ca1abc" },
      ingest,
      routing: routing({
        destinations: {
          app: { url: "http://localhost:3000/webhooks", via: "listen" },
          billing: { url: "https://api.acme.test/hooks" },
        },
        // Only the destination the cloud sends to is connected.
        connections: [{ source: "github", destination: "billing" }],
      }),
      online: false,
    });
    expect(route).toMatchObject({ id: "route", done: false, doneText: null });
    expect(route?.text).toContain(
      "Routing has app going through your machine, but no source is connected to it, so nothing would arrive.",
    );
    expect(route?.file?.text).toBe(Local.exampleConfig);
  });

  test("listening again names the environment where dh could be pointed elsewhere", () => {
    expect(Local.listenAgainCommand(hostedStack, mineId)).toBe(
      `dh listen -e ${mineId}`,
    );
    // With sign-in off the flags already say which.
    expect(Local.listenAgainCommand(openStack, EnvironmentId.local)).toBe(
      "dh listen --local",
    );
    expect(Local.listenAgainCommand(openStack, environmentId)).toBe(
      `dh listen --local -e ${environmentId}`,
    );
  });

  test("the example's provider address is this environment's", () => {
    const [, , route] = Local.steps({
      stack: hostedStack,
      environment: { id: mineId, slug: "m1n3k0ca1abc" },
      ingest,
      routing: routing({ destinations: {}, connections: [] }),
      online: false,
    });
    expect(route?.done).toBe(false);
    expect(route?.text).toContain(`Your provider sends to ${ingest}/stripe.`);
  });
});

describe("the environment menu", () => {
  const group = (name: string) => HtmlLocator.role("group", { name });
  const opened = (
    environments: ReadonlyArray<ReturnType<typeof environment>>,
    answers: ReadonlyArray<{
      readonly environmentId: string;
      readonly presence: ReturnType<typeof presence>;
    }>,
    members?: ReadonlyArray<typeof tomas>,
  ) =>
    Effect.map(
      HtmlScene.make(EnvironmentShellNoDeps, {
        environmentId,
        viewer: signedIn,
        places: [{ workspace: workspace(), environments }],
        now,
        held: false,
        path: "/env",
      }),
      (s) =>
        s.given(
          {
            menu: "environments",
            findError: null,
            localError: null,
            navOpenAt: null,
          },
          {
            presence: answers.map((answer) => ({
              args: {
                environmentId: EnvironmentId.EnvironmentId.make(
                  answer.environmentId,
                ),
              },
              value: answer.presence,
            })),
            ...(members === undefined ? {} : { members }),
          },
        ),
    );
  const shownNobody = { environmentId, presence: presence(null) };

  it.effect("before it is made: offered first, not connected", () =>
    Effect.gen(function* () {
      const s = yield* opened([production], [shownNobody]);
      s.expect(group("Linked from a machine")).toHaveText(
        "Linked from a machinelocalnot connected",
      );
      s.expect(HtmlLocator.role("menuitem", { name: /local/ })).toHaveAttribute(
        "href",
        false,
      );
    }),
  );

  it.effect("made and never connected: a link to it, not connected", () =>
    Effect.gen(function* () {
      const s = yield* opened([production, mine()], [shownNobody]);
      s.expect(group("Linked from a machine")).toHaveText(
        "Linked from a machinelocalnot connected",
      );
      s.expect(HtmlLocator.role("menuitem", { name: /local/ })).toHaveAttribute(
        "href",
        `/env/${mineId}`,
      );
      s.expect(group("Hosted")).toHaveText(/^Hostedproduction/);
    }),
  );

  it.effect("connected: the machine's name, and online", () =>
    Effect.gen(function* () {
      const s = yield* opened(
        [production, mine({ machine })],
        [
          shownNobody,
          {
            environmentId: mineId,
            presence: presence({ machine: "Mara's MacBook", online: true }),
          },
        ],
      );
      s.expect(group("Linked from a machine")).toHaveText(
        "Linked from a machinelocalMara's MacBookonline",
      );
    }),
  );

  it.effect("connected before: when it last connected, never online", () =>
    Effect.gen(function* () {
      const s = yield* opened(
        [production, mine({ machine })],
        [shownNobody, { environmentId: mineId, presence: presence(null) }],
      );
      s.expect(group("Linked from a machine")).toHaveText(
        "Linked from a machinelocalMara's MacBooklast connected 3h ago",
      );
      s.expect(Locator.text("online")).toBeAbsent();
    }),
  );

  it.effect(
    "another member's: after the person's own, by the member's name, never their address",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(
          [production, theirs, mine()],
          [shownNobody],
          [tomas],
        );
        s.expect(group("Linked from a machine")).toHaveText(
          "Linked from a machinelocalnot connectedlocalTomás Bergnot connected",
        );
        s.expect(Locator.text("tomas@acme.test")).toBeAbsent();
        s.expect(group("Hosted")).toHaveText("Hostedproductionp561ts4k0erc");
      }),
  );

  it.effect("another member's, while the members are not read", () =>
    Effect.gen(function* () {
      const s = yield* opened([production, theirs], [shownNobody]);
      s.keepPending("members");
      s.expect(group("Linked from a machine")).toHaveText(
        "Linked from a machinelocalnot connectedlocalanother membernot connected",
      );
    }),
  );
});

describe("the bar's status", () => {
  const bar = (
    shown: string,
    environments: ReadonlyArray<ReturnType<typeof environment>>,
  ) =>
    HtmlScene.make(EnvironmentShellNoDeps, {
      environmentId: EnvironmentId.EnvironmentId.make(shown),
      viewer: signedIn,
      places: [{ workspace: workspace(), environments }],
      now,
      held: false,
      path: "/env",
    });
  const status = HtmlLocator.role("status");

  it.effect(
    "on a local environment: nothing until presence answers, then how its machine stands, read out as it changes",
    () =>
      Effect.gen(function* () {
        const s = yield* bar(mineId, [production, mine()]);
        s.expect(status).toHaveAttribute("aria-live", "polite");
        s.expect(status).toHaveText("");

        const shown = {
          environmentId: EnvironmentId.EnvironmentId.make(mineId),
        };
        s.loaded("presence", shown, presence(null));
        s.expect(status).toHaveText("not connected");

        s.loaded(
          "presence",
          shown,
          presence({ machine: "Mara's MacBook", online: true }),
        );
        s.expect(status).toHaveText("Mara's MacBookonline");
      }),
  );

  it.effect("on a shared environment no machine linked: nothing", () =>
    Effect.gen(function* () {
      const s = yield* bar(environmentId, [production, mine()]);
      s.loaded("presence", { environmentId }, presence(null));
      s.expect(status).toBeAbsent();
    }),
  );

  it.effect("with sign-in off: the stack's environment is the local one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentShellNoDeps, {
        environmentId: EnvironmentId.local,
        viewer: Viewer.Local(),
        places: [],
        now,
        held: false,
        path: "/env",
      });
      s.loaded(
        "presence",
        { environmentId: EnvironmentId.local },
        presence(null),
      );
      s.expect(status).toHaveText("not connected");
    }),
  );
});

describe("picking it before it exists", () => {
  it.effect("makes it, for this workspace, and opens it", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentShellNoDeps, {
        environmentId,
        viewer: signedIn,
        places: [{ workspace: workspace(), environments: [production] }],
        now,
        held: false,
        path: "/env",
      });
      story.keepPending("presence");
      story
        .send(EnvironmentShellMessage.PickedNewLocal())
        .expectExact(OpenLocal);
      expect(story.pending[0]?.command.args).toEqual({
        workspaceId: workspace().id,
      });

      story
        .resolve(
          OpenLocal,
          EnvironmentShellMessage.OpenedLocal({
            environmentId: EnvironmentId.EnvironmentId.make(mineId),
          }),
        )
        .expectExact(Router.Push);
      expect(story.pending[0]?.command.args).toMatchObject({
        route: AppRoute.Overview({
          params: { environmentId: EnvironmentId.EnvironmentId.make(mineId) },
        }),
      });
      story.resolve(Router.Push, "navigated");
    }),
  );

  it.effect("says why, when it could not be opened", () =>
    Effect.gen(function* () {
      const props = {
        environmentId,
        viewer: signedIn,
        places: [{ workspace: workspace(), environments: [production] }],
        now,
        held: false,
        path: "/env",
      };
      const story = yield* Story.make(EnvironmentShellNoDeps, props);
      story.keepPending("presence");
      story
        .send(EnvironmentShellMessage.PickedNewLocal())
        .expectExact(OpenLocal);
      story.resolve(
        OpenLocal,
        EnvironmentShellMessage.FailedOpenLocal({
          message: "Nothing answered. Try again.",
        }),
      );
      expect(story.model.localError).toBe("Nothing answered. Try again.");

      const s = yield* HtmlScene.make(EnvironmentShellNoDeps, props);
      s.given({
        menu: null,
        findError: null,
        localError: story.model.localError,
        navOpenAt: null,
      });
      s.keepPending("presence");
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "Your local environment could not be opened. Nothing answered. Try again.",
      );
    }),
  );
});

describe("the Overview of a local environment", () => {
  const open = (
    local: {
      readonly signIn: boolean;
      readonly slug: string;
      readonly machine: ReturnType<typeof mine>["machine"];
      readonly api: string | null;
    },
    id = mineId,
  ) =>
    HtmlScene.make(OverviewPageNoDeps, {
      route: AppRoute.Overview({
        params: { environmentId: EnvironmentId.EnvironmentId.make(id) },
      }),
      now,
      ingest,
      freshness: "live",
      local,
    }).pipe(
      Effect.tap((s) => Effect.sync(() => s.loaded("sources", sources()))),
    );
  const hosted = {
    signIn: true,
    slug: "m1n3k0ca1abc",
    machine: null,
    api: "https://api.acme.test",
  };
  const steps = HtmlLocator.role("list", { name: "Connect your machine" });
  const commands = Locator.inside(
    Locator.attr("data-slot", "command"),
    Locator.tag("pre"),
  );
  /** The command a step gives to copy. */
  const commandOf = (step: string) =>
    Locator.inside(Locator.attr("data-step", step), commands);

  it.effect("waits for presence before it says anything of the machine", () =>
    Effect.gen(function* () {
      const s = yield* open(hosted);
      s.loaded("activity", empty).loaded("failed", { items: [], next: null });
      s.expect(Locator.attr("data-slot", "loading")).toExist();
      s.expect(steps).toBeAbsent();
      s.keepPending("presence").keepPending("routing");
    }),
  );

  it.effect(
    "never connected, nothing received: the steps alone, with every command written out",
    () =>
      Effect.gen(function* () {
        const s = yield* open(hosted);
        s.loaded("activity", empty)
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null))
          .loaded("routing", routing({ destinations: {}, connections: [] }));

        s.expect(Locator.text("Connect your machine")).toExist();
        s.expect(commands).toHaveCount(4);
        s.expect(commandOf("login")).toHaveText(
          "dh login --api-url https://api.acme.test",
        );
        s.expect(commandOf("use")).toHaveText("dh use m1n3k0ca1abc");
        s.expect(commandOf("route")).toHaveText("dh apply");
        s.expect(commandOf("listen")).toHaveText("dh listen");
        s.expect(
          Locator.inside(Locator.attr("data-slot", "file"), Locator.tag("pre")),
        ).toHaveText(Local.exampleConfig.replace(/\s+/g, " "));
        s.expect(
          Locator.text(
            "Your provider sends to https://in.acme.test/in/m1n3k0ca1abc/stripe.",
          ),
        ).toExist();
        s.expect(Locator.attr("data-slot", "waiting")).toHaveText(
          /Waiting for a machine/,
        );
        // Nothing of the ordinary screen: no figures, no first webhook.
        s.expect(Locator.text("Requests received")).toBeAbsent();
        s.expect(Locator.text("Send your first webhook")).toBeAbsent();
      }),
  );

  it.effect("routing through the machine applied: that step is done", () =>
    Effect.gen(function* () {
      const s = yield* open(hosted);
      s.loaded("activity", empty)
        .loaded("failed", { items: [], next: null })
        .loaded("presence", presence(null))
        .loaded("routing", viaListen);

      s.expect(Locator.attr("data-step", "route")).toHaveAttribute(
        "data-done",
        "true",
      );
      s.expect(Locator.attr("data-step", "route")).toHaveText(/Done/);
      s.expect(commands).toHaveCount(3);
      s.expect(Locator.attr("data-step", "listen")).toHaveAttribute(
        "data-done",
        "false",
      );
    }),
  );

  it.effect(
    "never connected, something received: the steps above the rest",
    () =>
      Effect.gen(function* () {
        const s = yield* open(hosted);
        s.loaded("activity", activity())
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null))
          .loaded("routing", viaListen);
        s.expect(steps).toExist();
        s.expect(Locator.text("Requests received")).toExist();
      }),
  );

  it.effect(
    "connected before: when, and the one command that brings it back",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          ...hosted,
          machine: mine({ machine }).machine,
        });
        s.loaded("activity", activity())
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null))
          .loaded("routing", viaListen);
        s.expect(Locator.text("Your machine is not connected")).toExist();
        s.expect(
          Locator.text(
            "Mara's MacBook last connected 3h ago. Run this there to connect it again.",
          ),
        ).toExist();
        s.expect(commands).toHaveCount(1);
        // Named, since dh may have been pointed elsewhere since.
        s.expect(commands).toHaveText(`dh listen -e ${mineId}`);
        s.expect(steps).toBeAbsent();
      }),
  );

  it.effect("connected: the ordinary screen", () =>
    Effect.gen(function* () {
      const s = yield* open(hosted);
      s.loaded("activity", empty)
        .loaded("failed", { items: [], next: null })
        .loaded("presence", presence({ machine: "desk", online: true }))
        .loaded("routing", viaListen);
      s.expect(steps).toBeAbsent();
      s.expect(Locator.text("Send your first webhook")).toExist();
    }),
  );

  it.effect(
    "with sign-in off: when dh listen is needed at all, and the two commands true there",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          { signIn: false, slug: "local", machine: null, api: null },
          EnvironmentId.local,
        );
        s.loaded("activity", empty)
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null))
          .loaded("routing", routing({ destinations: {}, connections: [] }));
        s.expect(Locator.text("Send through dh listen")).toExist();
        s.expect(
          Locator.text("a destination on localhost needs nothing more"),
        ).toExist();
        s.expect(commands).toHaveCount(2);
        s.expect(commandOf("route")).toHaveText("dh apply --local");
        s.expect(commandOf("listen")).toHaveText("dh listen --local");
        s.expect(Locator.text("dh login")).toBeAbsent();
      }),
  );

  it.effect(
    "routing that sends everything straight to its destinations: no machine is called for, and the ordinary screen",
    () =>
      Effect.gen(function* () {
        const direct = routing({
          destinations: { app: { url: "http://localhost:3000/webhooks" } },
          connections: [{ source: "stripe", destination: "app" }],
        });
        // With sign-in off, never connected, nothing received.
        const open1 = yield* open(
          { signIn: false, slug: "local", machine: null, api: null },
          EnvironmentId.local,
        );
        open1
          .loaded("activity", empty)
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null))
          .loaded("routing", direct);
        open1.expect(Locator.text("Send through dh listen")).toBeAbsent();
        open1.expect(steps).toBeAbsent();
        open1.expect(Locator.text("Send your first webhook")).toExist();

        // Hosted, a machine connected before: nothing for it to send, so
        // no way back is offered either.
        const open2 = yield* open({
          ...hosted,
          machine: mine({ machine }).machine,
        });
        open2
          .loaded("activity", activity())
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null))
          .loaded("routing", direct);
        open2
          .expect(Locator.text("Your machine is not connected"))
          .toBeAbsent();
        open2.expect(steps).toBeAbsent();
        open2.expect(Locator.text("Requests received")).toExist();

        // Before routing answers, neither the steps nor the screen: the
        // steps would flash for routing that does not need them.
        const open3 = yield* open(
          { signIn: false, slug: "local", machine: null, api: null },
          EnvironmentId.local,
        );
        open3
          .loaded("activity", empty)
          .loaded("failed", { items: [], next: null })
          .loaded("presence", presence(null));
        open3.expect(Locator.text("Send through dh listen")).toBeAbsent();
        open3.expect(steps).toBeAbsent();
        open3.expect(Locator.text("Send your first webhook")).toBeAbsent();
        open3.expect(Locator.attr("data-slot", "loading")).toExist();
        open3.keepPending("routing");
      }),
  );
});
