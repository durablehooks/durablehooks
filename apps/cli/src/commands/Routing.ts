/**
 * `dh apply` makes a config file the environment's routing, and
 * `dh routing` shows what is applied. Both show each source's address
 * whole, host and all, for a person to give a provider, and how each
 * source routing says something of verifies.
 *
 * Routing ahead of the file (a destination or connection added in the
 * dashboard since the file was last applied, which the file leaves out)
 * is not replaced: `dh apply` says what to add to the file, or to pass
 * `--force` (`RoutingAheadFormat.ts`).
 *
 * After applying routing in which a source verifies, `dh apply` reads the
 * sources' overview and warns on stderr of each that has no secret (with
 * the command that sets one) or is in report mode (`SourcesFormat.ts`).
 * Routing in which none verifies is applied and printed as it always was,
 * with no further call.
 */
import { RoutingGroup } from "@durablehooks/api/Api";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Console, Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { problem } from "../CommandResult.ts";
import { current } from "../DevelopmentProject.ts";
import * as Promotion from "../Promotion.ts";
import * as ConfigFile from "../ConfigFile.ts";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import {
  describe,
  whereLine,
  answerOf,
  type ApiClient,
  environmentOf,
  sessionEnded,
  show,
  target,
  clientAt,
} from "../Dh.ts";
import { exitWith } from "../Failures.ts";
import * as Ingest from "../Ingest.ts";
import * as RoutingAheadFormat from "../RoutingAheadFormat.ts";
import * as SourcesFormat from "../SourcesFormat.ts";

const PromotionResult = Schema.Struct({ version: Schema.Int });
const { endpoints } = RoutingGroup;

/** The routing, for a person: each connection with its source's address. */
const routingFor =
  (api: ApiClient, environmentId: EnvironmentId, local: boolean) =>
  (applied: AppliedRouting) =>
    Effect.map(Ingest.baseOfEnvironment(api, environmentId, local), (ingest) =>
      [
        DeliveryFormat.routing(applied, ingest),
        ...(applied.appliedAt === null
          ? []
          : SourcesFormat.routingSources(applied.definition)),
      ].join("\n"),
    );

export const apply = Command.make(
  "apply",
  {
    config: Flag.String("config").pipe(
      Flag.withAlias("c"),
      Flag.withDescription("Config file (default: durablehooks.config.ts)"),
      Flag.withDefault(ConfigFile.defaultPath),
    ),
    preview: Flag.Boolean("preview").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Show a redacted routing diff and confirmation code without writing",
      ),
    ),
    confirm: Flag.String("confirm").pipe(
      Flag.optional,
      Flag.withDescription(
        "Apply a reviewed --preview code to the unchanged target",
      ),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Replace routing, removing what was added in the dashboard",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ config, force, preview, confirm }) {
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const reviewing = preview || Option.isSome(confirm);
    if (preview && Option.isSome(confirm))
      return yield* problem("Choose --preview or --confirm.");
    if (!reviewing && !where.api.local && (yield* current))
      return yield* problem(
        "Local project detected. Review dh apply --preview before promoting routing.",
      );
    const definition = yield* ConfigFile.load(config).pipe(
      Effect.mapError((error) =>
        reviewing
          ? problem(
              "Check the local routing file. Preview requires a valid config.",
            )
          : error,
      ),
    );
    const api = yield* clientAt(where);
    let expectedVersion: number | undefined;
    if (reviewing) {
      const params = { environmentId };
      const previous = yield* api.routing.get({ params });
      const secrets = SourcesFormat.verifiesIn(definition).size
        ? yield* api.secrets.list({ params })
        : [];
      const plan = Promotion.plan(
        where.api.url,
        environmentId,
        previous,
        definition,
        force,
        new Set(secrets.filter((s) => s.kind === "source").map((s) => s.name)),
      );
      if (preview) return yield* show(Promotion.Plan, plan, Promotion.describe);
      if (
        Option.isNone(confirm) ||
        confirm.value !== plan.confirm ||
        plan.missingSecrets.length
      )
        return yield* problem(
          "Target, routing, secrets or flags differ. Run dh apply --preview again and resolve missing secrets.",
        );
      expectedVersion = previous.version;
      yield* Console.error(
        "Applying reviewed routing to " +
          where.api.url +
          " in " +
          environmentId,
      );
    }
    const ahead = yield* api.routing
      .apply({
        params: { environmentId },
        query: force ? { force: "true" } : {},
        payload:
          expectedVersion === undefined
            ? definition
            : { definition, expectedVersion },
      })
      .pipe(
        Effect.map(Option.some),
        Effect.catchTag("RoutingAhead", (refused) =>
          Effect.as(
            exitWith(
              reviewing
                ? "Routing changed or protected additions would be removed. Preview again."
                : RoutingAheadFormat.said(refused, config),
            ),
            Option.none(),
          ),
        ),
      );
    if (Option.isNone(ahead)) {
      return;
    }
    const applied = ahead.value;
    yield* Console.error(
      whereLine(where.api.url, yield* describe(environmentId, api)),
    );
    if (reviewing)
      return yield* show(
        PromotionResult,
        { version: applied.version },
        (r) =>
          "Applied routing v" + r.version + ". Check dh doctor on this target.",
      );
    yield* show(
      answerOf(endpoints.apply),
      applied,
      routingFor(api, environmentId, where.api.local),
    );
    // What to do about the sources that verify: on stderr, after the
    // result. Routing applied is not undone by an overview that could not
    // be read, so that only goes unsaid.
    if (SourcesFormat.verifiesIn(applied.definition).size > 0) {
      const overview = yield* api.sources
        .list({ params: { environmentId } })
        .pipe(Effect.option);
      if (Option.isSome(overview)) {
        for (const warning of SourcesFormat.applyWarnings(overview.value)) {
          yield* Console.error(warning);
        }
      }
    }
  }, sessionEnded),
).pipe(
  Command.withShortDescription("Apply a config file"),
  Command.withDescription(
    "Replace the environment's routing with a config file's",
  ),
);

export const routing = Command.make(
  "routing",
  {},
  Effect.fn(function* () {
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const api = yield* clientAt(where);
    const applied = yield* api.routing.get({ params: { environmentId } });
    yield* show(
      answerOf(endpoints.get),
      applied,
      routingFor(api, environmentId, where.api.local),
    );
  }, sessionEnded),
).pipe(Command.withDescription("Show routing"));
