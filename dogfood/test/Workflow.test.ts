/** The production deploy runs with the service's Cloudflare credentials
 * and a Slack token, so its workflow is held to what makes that safe: run
 * by hand on `main` alone, no inputs, read-only repository access, every
 * secret in one step, and that step stops, naming but never printing, when
 * a setting is missing. */
import { expect, test } from "bun:test";

const path = new URL("../../.github/workflows/dogfood.yml", import.meta.url);

interface Step {
  readonly name?: string;
  readonly env?: Record<string, string>;
  readonly run?: string;
}
interface Job {
  readonly if?: string;
  readonly environment?: string;
  readonly permissions?: unknown;
  readonly steps: ReadonlyArray<Step>;
}
interface Workflow {
  readonly on: Record<string, unknown>;
  readonly permissions: Record<string, string>;
  readonly concurrency: unknown;
  readonly jobs: Record<string, Job>;
}

const workflow = async () =>
  Bun.YAML.parse(await Bun.file(path).text()) as Workflow;

const deployStep = (parsed: Workflow) => {
  const step = parsed.jobs.deploy!.steps.find((s) => s.name === "Deploy");
  expect(step).toBeDefined();
  return step!;
};

test("only a manual run on main, without inputs or write access, can deploy", async () => {
  const parsed = await workflow();
  expect(Object.keys(parsed.on)).toEqual(["workflow_dispatch"]);
  expect(parsed.on.workflow_dispatch).toBeNull();
  expect(parsed.permissions).toEqual({ contents: "read" });
  expect(parsed.concurrency).toBeDefined();
  for (const job of Object.values(parsed.jobs)) {
    expect(job.if).toBe("${{ github.ref == 'refs/heads/main' }}");
    expect(job.permissions).toBeUndefined();
  }
  expect(parsed.jobs.deploy!.environment).toBe("production");
  expect(
    parsed.jobs.deploy!.steps.some((s) => s.run?.includes("$GITHUB_SHA")),
  ).toBe(true);
});

test("secrets reach the deploy step alone, and only the dogfood stack", async () => {
  const parsed = await workflow();
  const step = deployStep(parsed);
  const { env, ...rest } = step;
  const elsewhere = JSON.stringify({
    ...parsed,
    jobs: {
      ...parsed.jobs,
      deploy: {
        ...parsed.jobs.deploy,
        steps: parsed.jobs.deploy!.steps.map((s) => (s === step ? rest : s)),
      },
    },
  });
  expect(elsewhere).not.toContain("secrets.");
  expect(env).toMatchObject({
    DOGFOOD_GITHUB_REPOSITORY: "durablehooks/durablehooks",
    DOGFOOD_SLACK_BOT_TOKEN: "${{ secrets.DURABLEHOOKS_SLACK_BOT_TOKEN }}",
    DOGFOOD_SLACK_CHANNEL: "${{ secrets.DOGFOOD_SLACK_CHANNEL }}",
    DOGFOOD_ENVIRONMENT_ID: "${{ secrets.DOGFOOD_ENVIRONMENT_ID }}",
    DOGFOOD_SIGNING_SECRET: "${{ secrets.DOGFOOD_SIGNING_SECRET }}",
  });
  expect(Object.keys(env!)).not.toContain("DOGFOOD_SLACK_API_URL");
  const deploys = step.run!.match(/alchemy deploy[^\n]*/g);
  expect(deploys).toEqual([
    expect.stringContaining(
      "alchemy deploy dogfood/dogfood.run.ts --stage prod --yes",
    ),
  ]);
});

test("a missing setting stops the deploy and is named, never printed", async () => {
  const step = deployStep(await workflow());
  const values = {
    CLOUDFLARE_API_TOKEN: "cf-token-value",
    CLOUDFLARE_ACCOUNT_ID: "cf-account-value",
    DOGFOOD_SLACK_BOT_TOKEN: "xoxb-token-value",
    DOGFOOD_SLACK_CHANNEL: "channel-value",
    DOGFOOD_ENVIRONMENT_ID: "environment-value",
    DOGFOOD_SIGNING_SECRET: "whsec-value",
  };
  for (const name of Object.keys(values)) {
    // GitHub passes an unset secret as an empty string. `bun` is not on the
    // PATH given here, so a deploy that was not stopped fails differently.
    const env = { ...values, [name]: "" };
    const result = Bun.spawnSync(["bash", "-c", step.run!], {
      env: { ...env, PATH: "/usr/bin:/bin", RUNNER_TEMP: "/nonexistent" },
    });
    const output = result.stdout.toString() + result.stderr.toString();
    expect(result.exitCode).toBe(1);
    expect(output).toContain(
      `Set these in the production environment: ${name}`,
    );
    for (const value of Object.values(env).filter(Boolean))
      expect(output).not.toContain(value);
  }
});
