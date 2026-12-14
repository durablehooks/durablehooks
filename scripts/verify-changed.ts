/**
 * Select the local checks in docs/verification.md. Paths identify likely
 * boundaries. The person who changed the behaviour chooses any extra files.
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

export const changedFiles = (base: string, cwd = process.cwd()) => {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd });
    if (result.exitCode !== 0)
      throw new Error(
        `${result.stderr.toString().trim()}\nFetch the base or pass --base <ref>.`,
      );
    return result.stdout.toString();
  };
  const start = git("merge-base", "--", base, "HEAD").trim();
  const tracked = git("diff", "--name-only", "--no-renames", "-z", start, "--");
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  return [...new Set((tracked + untracked).split("\0").filter(Boolean))];
};

const screen =
  "Check the running screen with Effect UI devtools (apps/web/AGENTS.md).";
const boundary =
  "Shared boundary changed. Check docs/verification.md for additional integration files and journeys.";
const cli =
  "Check the changed command's journey and whether dh needs a changeset.";

interface Route {
  readonly path: RegExp;
  readonly integration?: string;
  readonly journey?: string;
  readonly note?: string;
}

/** First match per file, with narrower rules before each package fallback. */
export const routes: readonly Route[] = [
  {
    path: /^(apps\/api|adapters\/d1)\/src\/Mcp/,
    integration: "mcp",
    note: boundary,
  },
  {
    path: /^(apps\/api\/src\/Provider(Hooks|OAuth)|packages\/api\/src\/(Providers|catalogue)|apps\/web\/src\/app\/(queries\/GetProviders|pages\/connections\/ProviderForm)|apps\/cli\/src\/commands\/(Connections|Mcp))/,
    journey: "hosted/provider-oauth.e2e.ts",
    note: "Run bun run connections:e2e to include manual setup.",
  },
  {
    path: /^apps\/ingest\//,
    integration: "receive",
    journey: "local/receive.test.ts",
  },
  { path: /^apps\/dispatcher\//, integration: "deliver" },
  { path: /^apps\/meter\//, integration: "usage" },
  { path: /^apps\/notifier\//, integration: "notices" },
  { path: /^apps\/alerter\//, integration: "alerts" },
  { path: /^apps\/admin\/src\/Canary/, integration: "admin-canary" },
  { path: /^apps\/admin\/src\/SecretsKey/, integration: "secrets-key" },
  { path: /^apps\/admin\/src\/Usage/, integration: "usage" },
  {
    path: /^apps\/admin\/src\/(Slack|OperatorNotices)/,
    integration: "notices",
  },
  {
    path: /^(apps\/admin\/|packages\/api\/src\/Admin)/,
    integration: "admin",
    note: boundary,
  },
  { path: /^apps\/api\/src\/(Passkeys|RelyingParty)/, integration: "passkeys" },
  {
    path: /^(apps\/api\/src\/OpenSignUp|contexts\/tenancy\/src\/(domain\/SignUpOpen|application\/SignInPolicy))/,
    integration: "signup-open",
    note: boundary,
  },
  {
    path: /^(apps\/api\/src\/(PlanLimits|WorkspaceUsage)|packages\/api\/src\/Billing|apps\/environment\/src\/Terms)/,
    integration: "billing",
  },
  {
    path: /^(apps\/environment\/src\/.*(Socket|Watcher|Listener|PrincipalHeader)|apps\/api\/src\/Relay|packages\/api\/src\/(Relay|Presence))/,
    integration: "relay",
  },
  {
    path: /^(apps\/api\/src\/(NoStore|SetBy)|packages\/api\/src\/(Sources|Verdicts|CheckAgain|TestEvents))/,
    integration: "signatures",
  },
  {
    path: /^(packages\/api\/src\/Alerts|apps\/environment\/src\/Alert)/,
    integration: "alerts",
  },
  { path: /^apps\/environment\/src\/Usage/, integration: "usage-object" },
  { path: /^apps\/environment\/src\/Milestones/, integration: "notices" },
  { path: /^packages\/api\/src\/Request/, integration: "receive" },
  {
    path: /^(apps\/environment\/|packages\/api\/src\/Timeline|alchemy\.run\.ts$)/,
    integration: "deliver",
    note: boundary,
  },
  {
    path: /^(apps\/api|packages\/api)\//,
    integration: "hosted",
    note: boundary,
  },
  {
    path: /^apps\/web\/src\/admin\//,
    journey: "hosted/control-plane.e2e.ts",
    note: screen + " Use a signed-in operator stack.",
  },
  {
    path: /^apps\/web\/src\/(app|ui)\//,
    journey: "local/dashboard.e2e.ts",
    note: screen,
  },
  {
    path: /^apps\/web\/(content\/docs|src\/site)\//,
    journey: "local/docs.e2e.ts",
  },
  { path: /^apps\/web\/src\//, note: boundary },
  {
    path: /^apps\/cli\/src\/.*(Secret|Trigger|Verify|CheckAgain|Verdict)/,
    journey: "local/verification.test.ts",
    note: cli,
  },
  {
    path: /^apps\/cli\/src\/.*Listen/,
    journey: "local/listen.test.ts",
    note: cli,
  },
  {
    path: /^apps\/cli\/src\/.*Issue/,
    journey: "local/issues.e2e.ts",
    note: cli,
  },
  {
    path: /^apps\/cli\/src\/.*(Login|Logout|Credentials|Target|Selection)/,
    journey: "hosted/context.test.ts",
    note: cli,
  },
  { path: /^apps\/cli\//, journey: "local/cli.test.ts", note: cli },
];

export const plan = (files: readonly string[]) => {
  const integrations = new Set<string>();
  const journeys = new Set<string>();
  const notes = new Set<string>();
  const commands = [["run", "verify:fast"]];
  let lanes = false;
  let harness = false;
  for (const file of files) {
    if (/^test\/integration\/[^/]+\.test\.ts$/.test(file))
      integrations.add(file);
    else if (
      /^e2e\/journeys\/(local|hosted)\/[^/]+\.(test|e2e)\.ts$/.test(file)
    )
      journeys.add(file);
    else if (/\.md$/.test(file) && !file.startsWith("apps/web/content/"))
      continue;
    else if (/^(test\/(integration|support|lint)|patches)\//.test(file)) {
      lanes = true;
      if (file.startsWith("patches/"))
        integrations.add("test/integration/local-d1.test.ts");
    } else if (file.startsWith("e2e/")) {
      harness = true;
      journeys.add("e2e/journeys/local/receive.test.ts");
    } else if (!file.includes("/test/")) {
      const route = routes.find((rule) => rule.path.test(file));
      if (route?.integration)
        integrations.add(`test/integration/${route.integration}.test.ts`);
      if (route?.journey) journeys.add(`e2e/journeys/${route.journey}`);
      if (route?.note) notes.add(route.note);
      if (file === "package.json" || file === "bun.lock")
        notes.add(
          "For an Alchemy upgrade check open and mail lanes and local-d1.test.ts.",
        );
    }
  }
  const add = (script: string, targets: Set<string>) => {
    for (const file of targets) {
      if (existsSync(file)) commands.push(["run", script, file]);
      else
        notes.add(
          `Missing ${file}. Check which test now covers this behaviour.`,
        );
    }
  };
  if (lanes)
    commands.push(["run", "test:integration", "--lane=open", "--lane=mail"]);
  add("test:integration", integrations);
  if (harness) commands.push(["run", "test:harness"]);
  add("test:e2e", journeys);
  return { commands, notes: [...notes] };
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      base: { type: "string", default: "origin/main" },
      "dry-run": { type: "boolean" },
    },
  });
  const files = changedFiles(values.base);
  const { commands, notes } = plan(files);
  for (const file of files) console.log("Changed", JSON.stringify(file));
  for (const note of notes) console.log("Review:", note);
  for (const args of commands) {
    console.log("bun", ...args);
    if (values["dry-run"]) continue;
    const result = Bun.spawnSync([process.execPath, ...args], {
      stdio: ["inherit", "inherit", "inherit"],
    });
    if (result.exitCode !== 0) process.exit(result.exitCode);
  }
}
