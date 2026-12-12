/** Local-only agent tools. Binding to a developer-selected target keeps
 * project content and tool arguments from choosing where requests go. */
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Effect, Layer, Path, Schema } from "effect";
import { McpServer, Tool, Toolkit } from "effect/ai";
import * as Dev from "./Development.ts";
import * as Project from "./ProjectFixtures.ts";

const source = SourceName;
const delivery = Schema.Struct({
  id: Schema.Union([Dev.Id, Schema.Literal("latest")]),
});
const tools = Toolkit.make(
  Tool.make("list_events", {
    parameters: Schema.Struct({ source }),
    description: "List built-in and project fixtures",
    success: Project.Listed,
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("get_example", {
    parameters: Schema.Struct({ source, event: Project.Event }),
    description:
      "Read a synthetic example from this project or a built-in provider",
    success: Schema.Struct({ body: Schema.String }),
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("trigger_event", {
    parameters: Schema.Struct({
      source,
      event: Schema.optional(Project.Event),
      data: Schema.optional(Schema.String),
      repeat: Schema.optionalKey(Project.Copies),
      fault: Schema.optionalKey(Fault),
      seed: Schema.optionalKey(Schema.String),
    }),
    description:
      "Send a fixture or custom test body to the current dh dev handler",
    success: Dev.Summary,
    failure: Schema.String,
  }),
  Tool.make("run_scenario", {
    parameters: Schema.Struct({ source, name: Project.Name }),
    description: "Run a scenario at the local handler",
    success: Schema.Struct({
      results: Schema.Array(Dev.Summary),
      error: Schema.optional(Schema.String),
    }),
    failure: Schema.String,
  }),
  Tool.make("get_delivery", {
    parameters: delivery,
    description: "Read local attempts without bodies or headers",
    success: Dev.Summary,
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("replay_delivery", {
    parameters: delivery,
    description:
      "Retry one local delivery. This may repeat application effects.",
    success: Dev.Summary,
    failure: Schema.String,
  }),
);
const handlers = tools.toLayer({
  list_events: ({ source }) =>
    Project.list(source).pipe(
      Effect.provide(Path.layer),
      Effect.mapError((e) => e.message),
    ),
  get_example: ({ source, event }) =>
    Project.example(source, event).pipe(
      Effect.provide(Path.layer),
      Effect.map(({ body }) => ({ body })),
      Effect.mapError((e) => e.message),
    ),
  trigger_event: (input) =>
    Dev.send(input).pipe(
      Effect.provide(Path.layer),
      Effect.mapError((e) => e.message),
    ),
  run_scenario: ({ source, name }) =>
    Dev.runScenario(source, name).pipe(
      Effect.provide(Path.layer),
      Effect.mapError((e) => e.message),
    ),
  get_delivery: ({ id }) =>
    Dev.inspect(id).pipe(
      Effect.provide(Path.layer),
      Effect.map(Dev.summary),
      Effect.mapError((e) => e.message),
    ),
  replay_delivery: ({ id }) =>
    Dev.replay(id).pipe(
      Effect.provide(Path.layer),
      Effect.mapError((e) => e.message),
    ),
});
export const registrations = McpServer.toolkit(tools).pipe(
  Layer.provide(handlers),
);
