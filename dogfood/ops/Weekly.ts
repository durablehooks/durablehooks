/** Read only allowlisted aggregate counters. Public Actions summaries contain
 * only synthetic coverage. Operator evidence stays in the private report. */
import { labels, type Label } from "@durablehooks/notices/domain/McpMetrics";
import { Schema } from "effect";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Rows = Schema.Struct({
  results: Schema.Array(Schema.Tuple([Schema.Literals(labels), count, count])),
});
const Settings = Schema.Struct({
  MCP_POSTHOG_PROJECT: Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/)),
  MCP_POSTHOG_QUERY_KEY: Schema.NonEmptyString,
  DURABLEHOOKS_POSTHOG_HOST: Schema.optionalKey(
    Schema.Literals([
      "",
      "https://eu.i.posthog.com",
      "https://us.i.posthog.com",
    ]),
  ),
});

export const weekly = async (
  env: Record<string, string | undefined>,
  request: (url: string, init: RequestInit) => Promise<Response>,
) => {
  const config = Schema.decodeUnknownSync(Settings)(env);
  const host =
    config.DURABLEHOOKS_POSTHOG_HOST === "https://us.i.posthog.com"
      ? "https://us.posthog.com"
      : "https://eu.posthog.com";
  const selected = env.CI
    ? labels.filter((label) => label.startsWith("mcp probe "))
    : labels;
  const query = `SELECT event, sum(toInt64(properties.count)), countDistinct(toStartOfHour(timestamp))
    FROM events WHERE properties.source = 'server'
    AND event IN (${selected.map((label) => "'" + label + "'").join(", ")})
    AND timestamp >= toStartOfDay(now(), 'UTC') - INTERVAL 7 DAY
    AND timestamp < toStartOfDay(now(), 'UTC')
    GROUP BY event`;
  const response = await request(
    host + "/api/projects/" + config.MCP_POSTHOG_PROJECT + "/query/",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + config.MCP_POSTHOG_QUERY_KEY,
      },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
    },
  );
  if (response.status !== 200) throw new Error("Query unavailable");
  const rows = Schema.decodeUnknownSync(Rows)(await response.json());
  const totals = new Map<Label, number>();
  let hours = 0;
  for (const [label, value, buckets] of rows.results) {
    if (totals.has(label) || buckets > 168 || value < buckets)
      throw new Error("Invalid weekly totals");
    totals.set(label, value);
    if (label === "mcp probe successful reads") hours = buckets;
  }
  const coverage: string[] = [];
  const findings: string[] = [];
  const has = (...names: Label[]) => names.some((name) => totals.get(name));
  if (hours < 168)
    coverage.push(
      "Check missing hours against the hourly workflow and analytics export. A successful read alone cannot prove delivery.",
    );
  if (has("mcp probe failed calls", "mcp dogfood failed calls"))
    findings.push("Inspect failed calls and check OAuth renewal.");
  if (
    has(
      "mcp dogfood missing tools",
      "mcp dogfood missing capabilities",
      "mcp probe missing tools",
    )
  )
    findings.push("Review missing capabilities and tool discovery.");
  if (has("mcp dogfood dashboard fallbacks", "mcp dogfood api fallbacks"))
    findings.push(
      "Reproduce the investigation that required a dashboard or API fallback.",
    );
  if (has("mcp dogfood diagnosed over 15m", "mcp dogfood unresolved"))
    findings.push("Review slow or unresolved investigations.");
  if (!has("mcp dogfood diagnosed", "mcp dogfood unresolved"))
    findings.push(
      "No investigation outcomes reported. Diagnosis time is unknown.",
    );
  const summary = [
    "## MCP dogfood · previous seven UTC days",
    "",
    "Hours with successful probe reads: " + hours + "/168",
    "",
    ...coverage.map((line) => "- " + line),
    "",
    "Use the [weekly runbook](https://github.com/durablehooks/durablehooks/blob/main/dogfood/mcp.md#weekly-review) to inspect aggregate counts privately and verify hourly delivery results.",
  ].join("\n");
  return { summary, hours, totals, findings: findings.join("\n") };
};
if (import.meta.main) {
  try {
    const { summary, hours, totals, findings } = await weekly(
      process.env,
      fetch,
    );
    console.log(summary);
    if (!process.env.CI && process.argv.includes("--totals")) {
      console.log(findings);
      for (const name of labels) console.log(name, totals.get(name) ?? 0);
    }
    if (!hours) process.exitCode = 1;
  } catch {
    console.error(
      "Could not read weekly MCP counters. Check analytics settings and project query access.",
    );
    process.exitCode = 1;
  }
}
