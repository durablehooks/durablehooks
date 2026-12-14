/** Exercise the real workflow trigger against a local curl substitute so a
 * failed deployment check cannot pass silently or dump a response to CI. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { YAML } from "bun";

const workflow = YAML.parse(
  readFileSync(".github/workflows/mcp-dogfood.yml", "utf8"),
) as {
  jobs: { check: { steps: Array<{ run: string }> } };
};
const script = workflow.jobs.check.steps[0]!.run;
function trigger(body: string, status = 200, subdomain = "example") {
  const shell =
    `
 curl() {
   while [[ $# -gt 0 ]]; do
     if [[ "$1" == --output ]]; then printf '%s' "$REPLY_BODY" > "$2"; fi
     shift
   done
   printf '%s' "$STATUS"
 }
 ` + script;
  const run = Bun.spawnSync(["bash", "-c", shell], {
    env: {
      PATH: process.env.PATH,
      MODE: "smoke",
      SUBDOMAIN: subdomain,
      RUNNER_TOKEN: "x".repeat(40),
      REPLY_BODY: body,
      STATUS: String(status),
    },
  });
  return {
    code: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
  };
}
test("only a successful matching probe response passes the deployment check", () => {
  const ok = '{"ok":true,"mode":"smoke"}';
  expect(trigger(ok).code).toBe(0);
  expect(trigger(ok, 302).code).not.toBe(0);
  expect(trigger(ok, 200, "other.example/")).toEqual({ code: 1, output: "" });
  expect(trigger('{"ok":true,"mode":"hourly"}').code).not.toBe(0);
  expect(trigger("").code).not.toBe(0);
  expect(trigger(ok + ok).code).not.toBe(0);
});
test("the runner discloses only known failure stages", () => {
  expect(
    trigger('{"ok":false,"stage":"isolation","detail":"private"}', 503),
  ).toEqual({ code: 1, output: "::error::MCP smoke failed at isolation\n" });
  expect(trigger('{"stage":"private"}', 503)).toEqual({
    code: 1,
    output: "::error::MCP smoke failed at unexpected\n",
  });
});
