/** Reviewed routes cannot silently replace a target, loosen verification or overwrite a subscriber. */
import { expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { environmentId } from "./fixtures.ts";
import { Effect, Schema } from "effect";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Recipient, SourceName } from "@durablehooks/routing/domain/Names";
import { Repository } from "@durablehooks/routing/domain/GitHub";
import * as Actions from "@durablehooks/routing/domain/Actions";
import { preview } from "../../src/app/domain/RouteSample.ts";
import {
  plan,
  summary,
  Install,
  RoutesNoDeps,
  RouteMessage,
} from "../../src/app/pages/connections/Routes.ts";
import { subscribersOf } from "../../src/app/pages/requests/Sending.ts";

const draft = {
  source: SourceName.make("github"),
  recipient: Recipient.make("team"),
  filter: "all",
  slack: true,
} as const;
const repository = Repository.make("acme/widgets");
const routing = (verify: Schema.Json = "github") =>
  new AppliedRouting({
    version: 7,
    appliedAt: null,
    slackAction: { source: draft.source, repository, channel: "C0123456789" },
    definition: Schema.decodeUnknownSync(RoutingDefinition)({
      sources: { github: { verify } },
      destinations: { other: { url: "https://example.com/other" } },
      connections: [{ source: "github", destination: "other" }],
    }),
  });
test("preview and install a verified route while preserving unrelated deliveries", () => {
  const current = routing();
  const definition = plan(current, draft);
  if (!definition) throw new Error("missing plan");
  expect(definition.connections).toHaveLength(2);
  expect(definition.destinations["other"]).toEqual(
    current.definition.destinations["other"],
  );
  const installed = new AppliedRouting({ ...current, definition });
  expect(summary(installed).routes[0]?.targets).toEqual([
    "Slack · C0123456789",
  ]);
  expect(plan(installed, draft)).toBeUndefined();
  expect(subscribersOf(definition.destinations)).toEqual([]);
  expect(
    plan(routing({ as: "github", mode: "report" }), draft),
  ).toBeUndefined();
  expect(plan(routing("stripe"), draft)).toBeUndefined();
  expect(plan(AppliedRouting.none, draft)).toBeUndefined();
});
test("all sample previews use supported messages and failures never include successful deploys", () => {
  for (const filter of Actions.filters.literals)
    expect(preview(filter)).not.toContain("No notification");
  expect(preview("pull_request")).toBe("Pull request #42 opened");
  const run = {
    action: "completed",
    repository: { full_name: repository },
    workflow_run: {
      id: 2,
      run_number: 1,
      run_attempt: 1,
      path: ".github/workflows/deploy.yml",
      status: "completed",
      conclusion: "success",
      event: "push",
      head_branch: "main",
    },
  };
  expect(
    Actions.match("workflow_run", "workflow_run", run, repository)._tag,
  ).toBe("Some");
  expect(Actions.match("failures", "workflow_run", run, repository)._tag).toBe(
    "None",
  );
});

const props = { environmentId, initial: "github", ...summary(routing()) };
it.effect(
  "preview is reversible and only Create route submits the reviewed action",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RoutesNoDeps, props);
      const show = () =>
        s
          .fire(Locator.tag("form"), "submit", {
            entries: [
              ["source", "github"],
              ["filter", "all"],
              ["target", "+"],
            ],
          })
          .expectNone();
      show();
      s.expect(Locator.text("Test with sample data · nothing sent")).toExist();
      s.click(HtmlLocator.role("button", { name: "Back" })).expectNone();
      show();
      s.click(HtmlLocator.role("button", { name: "Create route" })).expectExact(
        Install,
      );
      expect(s.pending[0]?.command.args).toEqual({
        environmentId,
        version: 7,
        draft,
        action: props.slackAction,
      });
      s.resolve(Install, RouteMessage.Done());
      s.expect(Locator.text("Route created.")).toExist();
    }),
);
it.effect("failed installation clears the preview before another save", () =>
  Effect.gen(function* () {
    const s = yield* Story.make(RoutesNoDeps, props);
    s.send(
      RouteMessage.Preview({
        draft: { ...draft, source: SourceName.make("other") },
      }),
    );
    expect(s.model.notice).toContain("Select github");
    expect(s.model.draft).toBeNull();
    s.send(RouteMessage.Preview({ draft }));
    s.send(RouteMessage.Save()).expectExact(Install);
    s.resolve(Install, RouteMessage.Failed());
    expect(s.model.draft).toBeNull();
    expect(s.model.notice).toContain("Route not saved");
    s.send(RouteMessage.Save()).expectNone();
  }),
);
