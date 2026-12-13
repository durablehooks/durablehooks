/**
 * Connections as a place to add a destination: **New endpoint** and a
 * source's **Connect**, each opening the connect form, how a destination is
 * added on a member's own local environment, the dialog closing once the
 * form connected; and **Not in config**, marked only where a config file is
 * behind routing, with **Add to config** and the lines it gives; and a
 * provider's form, whose **Sign in with …** is the one button that starts
 * the provider's approval, apart from choosing manual setup.
 */
import { describe, expect } from "bun:test";
import { catalogue } from "@durablehooks/api/Providers";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { it } from "@durablehooks/testing/it";
import type { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import { BadgeTip } from "#ui/tooltip";
import {
  ConnectForm,
  ConnectFormEvents,
  type ConnectFormNoDeps,
} from "../../src/app/components/ConnectForm.ts";
import {
  AddToConfig,
  AddToConfigMessage,
} from "../../src/app/pages/connections/AddToConfig.ts";
import { ConnectionsPageNoDeps } from "../../src/app/pages/connections/ConnectionsPage.ts";
import {
  AwaitProviderNavigation,
  ProviderForm,
  ProviderMessage,
  SetupProvider,
} from "../../src/app/pages/connections/ProviderForm.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  activity,
  environmentId,
  now,
  routing,
  source,
  sources,
} from "./fixtures.ts";

const ingest = "https://in.acme.test/in/k3x9";

type Props = Parameters<typeof HtmlScene.make<typeof ConnectionsPageNoDeps>>[1];

const props = (overrides: Partial<Props> = {}): Props => ({
  route: AppRoute.Connections({ params: { environmentId } }),
  now,
  ingest,
  local: false,
  freshness: "live",
  via: null,
  ...overrides,
});

/** Applied from a file: billing, with stripe sent there. */
const fromFile = {
  destinations: { billing: { url: "https://api.acme.test/hooks" } },
  connections: [{ source: "stripe", destination: "billing" }],
};

/** The file's routing, then app added here with hello sent to it. */
const fileThenApp = routing(
  {
    destinations: {
      ...fromFile.destinations,
      app: { url: "http://localhost:3000/webhooks", via: "listen" },
    },
    connections: [
      ...fromFile.connections,
      { source: "hello", destination: "app" },
    ],
  },
  {
    destinations: ["app"],
    connections: [{ source: "hello", destination: "app" }],
  },
);

const open = (
  applied = routing(fromFile),
  overrides: Partial<Props> = {},
  overview = sources(source("stripe", { destinations: ["billing"] })),
) =>
  HtmlScene.make(ConnectionsPageNoDeps, props(overrides)).pipe(
    Effect.tap((s) =>
      Effect.sync(() =>
        s
          .loaded(
            "providers",
            catalogue.map((item) => ({ ...item, oauth: [item.name] })),
          )
          .loaded("routing", applied)
          .loaded("sources", overview)
          .loaded("secrets", [])
          .loaded("activity", activity({ destinations: [] })),
      ),
    ),
  );

/** The props the screen gave its connect form, if it drew one. */
const formProps = (view: Parameters<typeof Scene.children>[0]) =>
  Scene.children(view, ConnectForm)[0]?.props as
    Component.Props<typeof ConnectFormNoDeps> | undefined;

it.effect(
  "a filtered endpoint directory keeps the matching route and links to its traffic",
  () =>
    Effect.gen(function* () {
      const s = yield* open(
        fileThenApp,
        {
          route: AppRoute.Connections({
            params: { environmentId },
            search: { q: "HELLO" },
          }),
        },
        sources(
          source("stripe", { destinations: ["billing"] }),
          source("hello", { destinations: ["app"] }),
        ),
      );
      s.expect(Locator.attr("data-source", "hello")).toExist();
      s.expect(Locator.attr("data-source", "stripe")).toBeAbsent();
      s.expect(Locator.attr("data-destination", "app")).toExist();
      s.expect(Locator.attr("data-destination", "billing")).toBeAbsent();
      s.expect(
        HtmlLocator.role("link", { name: "Activity for hello" }),
      ).toHaveAttribute("href", `/env/${environmentId}/requests?source=hello`);
      s.expect(
        HtmlLocator.role("link", { name: "Clear the search" }),
      ).toHaveAttribute("href", `/env/${environmentId}/connections`);
    }),
);

const addDestination = HtmlLocator.role("button", { name: "New endpoint" });

describe("adding a destination from Connections", () => {
  it.effect(
    "a pending or failed lookup is not mistaken for a host that disabled sign-in",
    () =>
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(ConnectionsPageNoDeps, props());
        scene.keepPending("providers");
        scene
          .loaded("routing", routing(fromFile))
          .loaded("sources", sources())
          .loaded("secrets", [])
          .loaded("activity", activity({ destinations: [] }));
        scene.click(addDestination);
        scene.click(HtmlLocator.role("button", { name: "Polar" }));
        expect(
          Scene.children(scene.view, ProviderForm)[0]?.props,
        ).toMatchObject({ oauth: "pending" });
        scene.loadFailed(
          "providers",
          new Failure({
            reason: "unreachable",
            message: "Cannot reach the API.",
          }),
        );
        expect(
          Scene.children(scene.view, ProviderForm)[0]?.props,
        ).toMatchObject({ oauth: "failed" });
        scene.loaded(
          "providers",
          catalogue.map((item) => ({ ...item, oauth: [item.name] })),
        );
        expect(
          Scene.children(scene.view, ProviderForm)[0]?.props,
        ).toMatchObject({ oauth: ["polar"] });
      }),
  );

  for (const provider of ["Polar", "GitHub"]) {
    it.effect(
      "offers automatic " +
        provider +
        " when the hosted environment offers OAuth",
      () =>
        Effect.gen(function* () {
          for (const local of [false, true]) {
            const scene = yield* open(routing(fromFile), { local });
            scene.click(addDestination);
            scene.click(HtmlLocator.role("button", { name: provider }));
            const [form] = Scene.children(scene.view, ProviderForm);
            expect(form?.props).toMatchObject({
              provider: provider.toLowerCase(),
              oauth: local ? [] : [provider.toLowerCase()],
              environmentId,
            });
            expect(formProps(scene.view)).toBeUndefined();
          }
        }),
    );
  }

  it.effect(
    "a fresh workspace is one empty state, its one action New endpoint",
    () =>
      Effect.gen(function* () {
        const bare = routing({ destinations: {}, connections: [] });
        const s = yield* open(
          new AppliedRouting({ ...bare, appliedAt: null }),
          {},
          sources(),
        );
        s.expect(Locator.attr("data-slot", "no-connections")).toHaveText(
          /No endpoints/,
        );
        s.expect(addDestination).toHaveCount(1);
        for (const slot of ["connections", "sources", "destinations"]) {
          s.expect(Locator.attr("data-slot", slot)).toBeAbsent();
        }
        // Nothing applied: no version to name.
        s.expect(Locator.text("Version", { exact: false })).toBeAbsent();
        s.click(addDestination);
        s.expect(Locator.attr("data-slot", "connect-dialog")).toExist();
      }),
  );

  it.effect(
    "a source seen but not routed keeps the tables, so it can be connected",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          routing({ destinations: {}, connections: [] }),
          {},
          sources(source("shopify", { inRouting: false, destinations: [] })),
        );
        s.expect(Locator.attr("data-slot", "no-connections")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "connections")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "destinations")).toBeAbsent();
        s.expect(
          HtmlLocator.role("button", { name: "Connect shopify" }),
        ).toExist();
      }),
  );

  it.effect(
    "every provider Get started offers is in the dialog: Stripe takes the connect form with its check",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.click(addDestination);
        for (const name of ["Stripe", "Shopify", "Polar", "GitHub"]) {
          s.expect(HtmlLocator.role("button", { name })).toExist();
        }
        s.click(HtmlLocator.role("button", { name: "Stripe" }));
        expect(formProps(s.view)).toMatchObject({
          source: null,
          verify: "stripe",
        });
        expect(Scene.children(s.view, ProviderForm)).toEqual([]);
      }),
  );

  it.effect("New endpoint opens the connect form with a source to type", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.expect(addDestination).toHaveCount(1);
      s.expect(Locator.attr("data-slot", "connect-dialog")).toBeAbsent();
      expect(formProps(s.view)).toBeUndefined();

      s.click(addDestination);
      s.expect(
        HtmlLocator.role("button", { name: "Any HTTP sender" }),
      ).toHaveAttribute("aria-pressed", "true");
      s.expect(Locator.attr("data-slot", "connect-dialog")).toExist();
      s.expect(HtmlLocator.role("heading", { name: "New endpoint" })).toExist();
      expect(formProps(s.view)).toEqual({
        environmentId,
        source: null,
        verify: "choose",
        via: null,
        destinations: [{ name: "billing", url: "https://api.acme.test/hooks" }],
        pushed: true,
      });
    }),
  );

  it.effect(
    "a source routing does not name offers Connect, the form fixed to it",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          routing(fromFile),
          {},
          sources(
            source("stripe", { destinations: ["billing"] }),
            source("shopify", { inRouting: false, destinations: [] }),
          ),
        );
        s.click(HtmlLocator.role("button", { name: "Connect shopify" }));
        s.expect(
          HtmlLocator.role("heading", { name: "Connect shopify" }),
        ).toExist();
        expect(formProps(s.view)).toMatchObject({
          source: "shopify",
          verify: "shopify",
        });
      }),
  );

  it.effect("an unfamiliar sender must choose a signature check", () =>
    Effect.gen(function* () {
      const s = yield* open(
        routing(fromFile),
        {},
        sources(source("events", { inRouting: false, destinations: [] })),
      );
      s.click(HtmlLocator.role("button", { name: "Connect events" }));
      expect(formProps(s.view)).toMatchObject({
        source: "events",
        verify: "choose",
      });
    }),
  );

  it.effect("the dialog closes once the form connected, or on Cancel", () =>
    Effect.gen(function* () {
      const s = yield* open(
        routing(fromFile),
        {},
        sources(
          source("stripe", { destinations: ["billing"] }),
          source("shopify", { inRouting: false, destinations: [] }),
        ),
      );
      s.click(addDestination);
      s.expect(
        HtmlLocator.role("button", { name: "Any HTTP sender" }),
      ).toHaveAttribute("aria-pressed", "true");
      s.childEmit(
        ConnectForm,
        "connect:",
        ConnectFormEvents.Connected({
          source: "hello",
          destination: "app",
          url: "https://app.acme.test/webhooks",
        }),
      );
      s.expect(Locator.attr("data-slot", "connect-dialog")).toBeAbsent();
      expect(formProps(s.view)).toBeUndefined();

      s.click(HtmlLocator.role("button", { name: "Connect shopify" }));
      s.expect(Locator.attr("data-slot", "connect-dialog")).toExist();
      s.click(HtmlLocator.role("button", { name: "Cancel" }));
      s.expect(Locator.attr("data-slot", "connect-dialog")).toBeAbsent();
    }),
  );

  it.effect(
    "on a member's own local environment the destination is added for a machine",
    () =>
      Effect.gen(function* () {
        const s = yield* open(routing(fromFile), { via: "listen" });
        s.click(addDestination);
        s.expect(
          HtmlLocator.role("button", { name: "Any HTTP sender" }),
        ).toHaveAttribute("aria-pressed", "true");
        expect(formProps(s.view)?.via).toBe("listen");
      }),
  );

  it.effect("the version counts every change, from the file or from here", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.expect(Locator.text("Version 4 · applied 12m ago")).toHaveAttribute(
        "title",
        "Counts every change: applied with dh apply, or connected here",
      );
      s.expect(Locator.text("Read-only", { exact: false })).toBeAbsent();
    }),
  );
});

describe("Not in config", () => {
  const marked = Locator.attr("data-slot", "not-in-config");

  it.effect(
    "a destination added beside a file's routing is marked, with Add to config",
    () =>
      Effect.gen(function* () {
        const s = yield* open(fileThenApp);
        s.expect(
          Locator.inside(Locator.attr("data-destination", "app"), marked),
        ).toExist();
        s.expect(
          Locator.inside(Locator.attr("data-destination", "billing"), marked),
        ).toBeAbsent();
        const [badge] = Scene.children(s.view, BadgeTip);
        expect(badge?.props).toMatchObject({
          text: "Not in config",
          tip: expect.stringMatching(/dh apply refuses the config file/),
        });
        const [add] = Scene.children(s.view, AddToConfig);
        expect(add?.props).toEqual({
          environmentId,
          name: "app",
          destinations: [
            {
              name: "app",
              url: "http://localhost:3000/webhooks",
              via: "listen",
            },
          ],
          connections: [{ source: "hello", destination: "app" }],
          sources: [],
          local: false,
        });
        expect(Scene.children(s.view, AddToConfig)).toHaveLength(1);
      }),
  );

  it.effect(
    "routing built only here has no file to be behind: nothing marked",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          routing(
            {
              destinations: { app: { url: "https://app.acme.test/webhooks" } },
              connections: [{ source: "hello", destination: "app" }],
            },
            {
              destinations: ["app"],
              connections: [{ source: "hello", destination: "app" }],
            },
          ),
          {},
          sources(),
        );
        s.expect(Locator.attr("data-destination", "app")).toExist();
        s.expect(marked).toBeAbsent();
        expect(Scene.children(s.view, AddToConfig)).toEqual([]);
      }),
  );

  it.effect("nothing added: nothing marked", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.expect(marked).toBeAbsent();
      expect(Scene.children(s.view, AddToConfig)).toEqual([]);
    }),
  );
});

describe("Add to config", () => {
  const added = {
    environmentId,
    name: "app",
    destinations: [
      {
        name: "app",
        url: "http://localhost:3000/webhooks",
        via: "listen" as const,
      },
    ],
    connections: [{ source: "hello", destination: "app" }],
    local: true,
  };

  it.effect(
    "gives the lines to add and the command that applies them, to copy",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddToConfig, added);
        s.expect(
          Locator.attr("data-slot", "add-to-config-dialog"),
        ).toBeAbsent();
        s.click(
          HtmlLocator.role("button", { name: "Add app to the config file" }),
        );
        s.expect(Locator.attr("data-slot", "file")).toHaveCount(2);
        s.expect(Locator.attr("data-slot", "add-to-config-dialog")).toHaveText(
          /destinations\s*app: \{ url: "http:\/\/localhost:3000\/webhooks", via: "listen" \},\s*connections\s*\{ source: "hello", destination: "app" \},/,
        );
        s.expect(Locator.attr("data-slot", "command")).toHaveText(
          `dh apply --local -e ${environmentId}`,
        );

        const story = yield* Story.make(AddToConfig, added);
        story.send(AddToConfigMessage.ClickedAdd());
        expect(story.model.open).toBe(true);
        story.send(AddToConfigMessage.ClosedAdd());
        expect(story.model.open).toBe(false);
      }),
  );

  it.effect(
    "a connection to a destination the file has: only its line, and signed in an API key applies it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddToConfig, {
          ...added,
          name: "billing",
          destinations: [],
          connections: [{ source: "shopify", destination: "billing" }],
          local: false,
        });
        s.click(
          HtmlLocator.role("button", {
            name: "Add billing to the config file",
          }),
        );
        s.expect(Locator.attr("data-slot", "file")).toHaveCount(1);
        s.expect(Locator.attr("data-slot", "file")).toHaveText(
          /connections\s*\{ source: "shopify", destination: "billing" \},/,
        );
        s.expect(
          Locator.text("then apply with an API key", { exact: false }),
        ).toExist();
        s.expect(Locator.attr("data-slot", "command")).toHaveText(
          `dh apply -e ${environmentId}`,
        );
      }),
  );
});

describe("a provider's sign-in", () => {
  const cases = [
    {
      provider: "polar" as const,
      title: "Polar",
      oauth: ["polar-sandbox", "polar"] as const,
      entries: [["mode", "sandbox"]],
      sent: { sandbox: true },
    },
    {
      provider: "github" as const,
      title: "GitHub",
      oauth: ["github"] as const,
      entries: [["repo", "example/demo"]],
      sent: { repository: "example/demo" },
    },
  ];
  const form = (
    provider: "polar" | "github",
    oauth: Component.Props<typeof ProviderForm>["oauth"],
  ) =>
    HtmlScene.make(ProviderForm, {
      provider,
      environmentId,
      oauth,
      via: null,
      destinations: [],
    });
  const filled = (
    provider: "polar" | "github",
    extra: ReadonlyArray<Array<string>>,
  ) => ({
    entries: [
      ["source", provider],
      ["url", "https://app.acme.test/hooks"],
      ["event", provider === "polar" ? "subscription.active" : "push"],
      ...extra,
    ],
  });
  const formSlot = Locator.attr("data-slot", "provider-form");
  const alert = HtmlLocator.role("alert");

  for (const state of ["pending", "failed"] as const) {
    it.effect(
      "manual setup remains available while the provider lookup is " + state,
      () =>
        Effect.gen(function* () {
          const s = yield* form("polar", state);
          s.expect(
            HtmlLocator.role(state === "pending" ? "status" : "alert"),
          ).toHaveText(
            state === "pending"
              ? /Checking sign-in options/
              : /Couldn’t load sign-in options/,
          );
          s.expect(
            Locator.text("Polar sign-in is unavailable here."),
          ).toBeAbsent();
          s.expect(
            HtmlLocator.role("button", { name: "Create source" }),
          ).toHaveAttribute("type", "submit");
          s.fire(formSlot, "submit", filled("polar", []));
          expect(s.pending[0]?.command.args).toMatchObject({
            automatic: false,
            payload: { provider: "polar" },
          });
          s.resolve(
            SetupProvider,
            ProviderMessage.Failed({ message: "Please retry." }),
          );
          s.props({
            provider: "polar",
            environmentId,
            oauth: ["polar-sandbox"],
            via: null,
            destinations: [],
          });
          s.expect(
            HtmlLocator.role("button", { name: "Manual" }),
          ).toHaveAttribute("aria-pressed", "true");
        }),
    );
  }
  for (const { provider, title, oauth, entries, sent } of cases) {
    const signIn = HtmlLocator.role("button", {
      name: "Sign in with " + title,
    });

    it.effect(
      "Sign in with " + title + " is the button that starts the approval",
      () =>
        Effect.gen(function* () {
          const s = yield* form(provider, oauth);
          // One button says it signs in, and it sends the form: choosing a
          // way to set up is a separate choice that never says "Sign in".
          s.expect(signIn).toHaveCount(1);
          s.expect(signIn).toHaveAttribute("type", "submit");
          s.expect(
            HtmlLocator.role("button", { name: "Automatic" }),
          ).toHaveAttribute("aria-pressed", "true");

          s.fire(formSlot, "submit", filled(provider, entries));
          expect(s.pending[0]?.command.args).toMatchObject({
            environmentId,
            automatic: true,
            payload: { provider, url: "https://app.acme.test/hooks", ...sent },
          });
          s.expect(
            HtmlLocator.role("button", { name: "Opening " + title + "…" }),
          ).toHaveAttribute("data-loading", "");

          // The address is handed to the browser: until it leaves, the button
          // says where it is going, so a second press is not invited.
          s.resolve(SetupProvider, ProviderMessage.Redirecting()).expectExact(
            AwaitProviderNavigation,
          );
          s.expect(
            HtmlLocator.role("button", { name: "Opening " + title + "…" }),
          ).toHaveAttribute("data-loading", "");
          s.expect(signIn).toBeAbsent();
          s.resolve(
            AwaitProviderNavigation,
            ProviderMessage.Failed({ message: "Try sign-in again." }),
          );
          s.expect(alert).toHaveText("Try sign-in again.");
          s.expect(signIn).toHaveAttribute("data-loading", false);
          s.expect(
            HtmlLocator.role("button", { name: "Manual" }),
          ).toHaveAttribute("disabled", false);
        }),
    );

    it.effect(
      title + " sign-in that fails says why, and can be tried again",
      () =>
        Effect.gen(function* () {
          const s = yield* form(provider, oauth);
          s.fire(formSlot, "submit", filled(provider, entries));
          s.resolve(
            SetupProvider,
            ProviderMessage.Failed({
              message:
                "OAuth is unavailable for this provider here. Use manual setup.",
            }),
          );
          s.expect(alert).toHaveText(/Use manual setup/);
          s.expect(signIn).toHaveCount(1);
          s.expect(signIn).toHaveAttribute("data-loading", false);

          // Manual setup stays one press away, and the alert goes with it.
          s.click(HtmlLocator.role("button", { name: "Manual" }));
          s.expect(alert).toBeAbsent();
          s.expect(signIn).toBeAbsent();
          s.fire(formSlot, "submit", filled(provider, []));
          expect(s.pending[0]?.command.args).toMatchObject({
            automatic: false,
            payload: { provider },
          });
          expect(s.pending[0]?.command.args).not.toHaveProperty(
            "payload.sandbox",
          );
          s.resolve(
            SetupProvider,
            ProviderMessage.Connected({
              result: {
                source: provider,
                destination: "app",
                provider,
                endpoint: "https://in.acme.test/in/k3x9/" + provider,
                registered: false,
                events: [],
                instructions: "",
              },
            }),
          );
          s.expect(
            HtmlLocator.role("link", { name: "Set signing secret" }),
          ).toExist();
        }),
    );

    it.effect(
      "where " +
        title +
        " sign-in is unavailable, the form says so and sets up by hand",
      () =>
        Effect.gen(function* () {
          const s = yield* form(provider, []);
          s.expect(signIn).toBeAbsent();
          s.expect(HtmlLocator.role("button", { name: "Manual" })).toBeAbsent();
          s.expect(
            Locator.text(title + " sign-in is unavailable here.", {
              exact: false,
            }),
          ).toExist();
          s.expect(
            HtmlLocator.role("button", { name: "Create source" }),
          ).toHaveAttribute("type", "submit");
        }),
    );
  }

  it.effect(
    "GitHub sign-in without a repository asks for one and sends nothing",
    () =>
      Effect.gen(function* () {
        const s = yield* form("github", ["github"]);
        s.fire(formSlot, "submit", filled("github", [["repo", "demo"]]));
        expect(s.pending).toEqual([]);
        s.expect(alert).toHaveText(
          "Enter the GitHub repository as owner/repo.",
        );
      }),
  );
});

it.effect(
  "the three directories keep receiving routes and subscribers separate",
  () =>
    Effect.gen(function* () {
      const mixed = routing({
        ...fromFile,
        destinations: {
          ...fromFile.destinations,
          "acme.main": {
            url: "https://customer.example.com",
            events: ["invoice.paid"],
          },
        },
      });
      for (const section of [
        "sources",
        "destinations",
        "subscribers",
      ] as const) {
        const s = yield* open(mixed, {
          route: AppRoute.Connections({
            params: { environmentId },
            search: { section },
          }),
        });
        for (const [directory, locator] of [
          ["sources", Locator.attr("data-source", "stripe")],
          ["destinations", Locator.attr("data-destination", "billing")],
          ["subscribers", Locator.attr("data-destination", "acme.main")],
        ] as const) {
          if (section === directory) s.expect(locator).toExist();
          else s.expect(locator).toBeAbsent();
        }
        if (section === "subscribers")
          s.expect(Locator.attr("data-slot", "new-connection")).toBeAbsent();
      }
    }),
);
