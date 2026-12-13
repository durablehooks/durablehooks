/** Local-only agent tools. Binding to developer-selected targets keeps
 * project content and tool arguments from choosing where requests go: a
 * tool names a source, and only `dh dev` decides where that source sends. */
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
  Tool.make("list_targets", {
    parameters: Tool.EmptyParams,
    description:
      "List the handlers selected with dh dev: source, loopback address, signing preset and whether its key file is ready. Never returns keys.",
    success: Schema.Struct({
      root: Schema.String,
      targets: Schema.Array(Dev.Described),
    }),
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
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
      githubEvent: Schema.optionalKey(Project.GitHubEvent),
      repeat: Schema.optionalKey(Project.Copies),
      fault: Schema.optionalKey(Fault),
      seed: Schema.optionalKey(Schema.String),
    }),
    description:
      "Send a fixture or custom test body to the handler dh dev selected for this source. For a GitHub event with no built-in example, name it as GitHub does (workflow_job.completed) and pass its body as data: it is sent with x-github-event and a new x-github-delivery. For a GitHub project fixture, set event to the fixture name and githubEvent to the GitHub event name, such as workflow_run. With fault, ok means the handler rejected it with 400, 401 or 403; read note",
    success: Dev.Summary,
    failure: Schema.String,
  }),
  Tool.make("run_scenario", {
    parameters: Schema.Struct({ source, name: Project.Name }),
    description: "Run a scenario at the handler selected for this source",
    success: Schema.Struct({
      results: Schema.Array(Dev.Summary),
      error: Schema.optional(Schema.String),
    }),
    failure: Schema.String,
  }),
  Tool.make("get_delivery", {
    parameters: delivery,
    description:
      "Read local attempts, a hint and the next command. Never bodies, header values or the handler's answer",
    success: Dev.Summary,
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("replay_delivery", {
    parameters: delivery,
    description:
      "Retry one local delivery with its original fault, if any. This may repeat application effects.",
    success: Dev.Summary,
    failure: Schema.String,
  }),
);
const handlers = tools.toLayer({
  list_targets: () =>
    Dev.status.pipe(
      Effect.provide(Path.layer),
      Effect.mapError((e) => e.message),
    ),
  list_events: ({ source }) =>
    Project.list(source).pipe(
      Effect.provide(Path.layer),
      Effect.mapError((e) => e.message),
    ),
  get_example: ({ source, event }) =>
    Project.example(source, event, { via: "mcp" }).pipe(
      Effect.provide(Path.layer),
      Effect.map(({ body }) => ({ body })),
      Effect.mapError((e) => e.message),
    ),
  trigger_event: (input) =>
    Dev.send({ ...input, via: "mcp" }).pipe(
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
