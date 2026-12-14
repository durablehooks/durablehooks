/** Enrolment is deployment-only. Neither a tool argument nor a caller-supplied
 * environment can opt a tenant into internal dogfooding. Only fixed counters
 * cross the queue, including when a caller guesses an unknown tool name. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type * as Metrics from "@durablehooks/notices/domain/McpMetrics";
import { Config, Effect, Option, Schema } from "effect";

const timing = {
  under_1m: "diagnosed under 1m",
  "1_to_5m": "diagnosed 1 to 5m",
  "5_to_15m": "diagnosed 5 to 15m",
  over_15m: "diagnosed over 15m",
} as const satisfies Record<string, Metrics.Signal>;
const report = Schema.Struct({
  consent: Schema.Literal(true),
  outcome: Schema.Literals(["diagnosed", "unresolved"]),
  fallback: Schema.Literals(["none", "dashboard", "api", "both"]),
  missingCapability: Schema.optionalKey(Schema.Boolean),
  timeToDiagnosis: Schema.optionalKey(
    Schema.Literals(["under_1m", "1_to_5m", "5_to_15m", "over_15m"]),
  ),
});
const decode = Schema.decodeUnknownOption(report, {
  onExcessProperty: "error",
});
export const tool = {
  name: "report_investigation_outcome",
  description:
    "Optional internal feedback. Only with the user's explicit consent for this report, submit one aggregate outcome per investigation. Include timeToDiagnosis only for diagnosed cases when known. Never include case details or identifiers. Do not retry.",
  inputSchema: {
    ...Schema.toJsonSchemaDocument(report).schema,
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
};
const investigations = new Set([
  "list_outgoing_events",
  "search_requests",
  "list_deliveries",
  "search_deliveries",
  "get_delivery",
  "get_timeline",
  "list_issues",
  "get_delivery_metrics",
  "get_destination_health",
]);
type Count = (label: Metrics.Label) => Effect.Effect<void>;
type Preferences = {
  readonly cookies: Readonly<Record<string, string | undefined>>;
  readonly headers: Readonly<Record<string, string | undefined>>;
};
const environments = (csv: string) =>
  Schema.decodeUnknownOption(Schema.Array(EnvironmentId))(
    csv
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );

export const make = (
  enabled: boolean,
  dogfood: string,
  probe: string,
  count: Count,
) => {
  const internal = environments(dogfood);
  const synthetic = environments(probe);
  return (id: EnvironmentId, request: Preferences) => {
    if (
      !enabled ||
      Option.isNone(internal) ||
      Option.isNone(synthetic) ||
      request.cookies["dh-no-count"] === "1" ||
      request.headers["sec-gpc"] === "1"
    )
      return;
    const human = internal.value.includes(id);
    const robot = synthetic.value.includes(id);
    if (human === robot) return;
    const group = human ? "dogfood" : "probe";
    const send = (signal: Metrics.Signal) => count(`mcp ${group} ${signal}`);
    return {
      failed: (missing: boolean) =>
        missing
          ? send("failed calls").pipe(Effect.andThen(send("missing tools")))
          : send("failed calls"),
      read: (name: string) =>
        investigations.has(name)
          ? send("successful reads").pipe(
              Effect.andThen(send("investigation reads")),
            )
          : send("successful reads"),
      submit: !human
        ? undefined
        : Effect.fn("McpFeedback.submit")(function* (args: unknown) {
            const parsed = decode(args);
            if (Option.isNone(parsed)) return false;
            const { outcome, fallback, missingCapability, timeToDiagnosis } =
              parsed.value;
            if (timeToDiagnosis && outcome !== "diagnosed") return false;
            yield* send(outcome);
            if (timeToDiagnosis) yield* send(timing[timeToDiagnosis]);
            if (missingCapability) yield* send("missing capabilities");
            if (fallback === "dashboard" || fallback === "both")
              yield* send("dashboard fallbacks");
            if (fallback === "api" || fallback === "both")
              yield* send("api fallbacks");
            return true;
          }),
    };
  };
};
export type Settings = ReturnType<typeof make>;
export const settings = Effect.fn("McpFeedback.settings")(function* (
  enabled: boolean,
  count: Count,
) {
  const dogfood = yield* Config.String(
    "DURABLEHOOKS_MCP_DOGFOOD_ENVIRONMENTS",
  ).pipe(Config.withDefault(""));
  const probe = yield* Config.String(
    "DURABLEHOOKS_MCP_PROBE_ENVIRONMENTS",
  ).pipe(Config.withDefault(""));
  return make(enabled, dogfood, probe, count);
});
