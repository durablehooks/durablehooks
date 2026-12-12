/**
 * What CI puts on the notices queue for a deploy (`deploy.yml`, through
 * `.github/scripts/deploy-notice.sh`) is a notice the notifier reads: the
 * script is run here as the workflow runs it, and what it prints is
 * decoded with the queue's own Schema (`NoticeMessage`). A field renamed
 * on either side fails here, not in a deploy. And the workflow looks the
 * queue up by the name `prod` gives it.
 */
import { describe, expect, test } from "bun:test";
import {
  DeployEnded,
  DeployStarted,
} from "@durablehooks/notices/domain/Notice";
import { DateTime, Schema } from "effect";
import { NoticeMessage, prodName } from "../src/NoticeQueueResource.ts";

const workflow = new URL(
  "../../../.github/workflows/deploy.yml",
  import.meta.url,
).pathname;

const script = new URL(
  "../../../.github/scripts/deploy-notice.sh",
  import.meta.url,
).pathname;

/** What the script prints with the workflow's values, and these. */
const run = (kind: string, values: Record<string, string> = {}) => {
  const ran = Bun.spawnSync(["bash", script, kind], {
    env: {
      PATH: process.env["PATH"] ?? "",
      STAGE: "prod",
      SHA: "3f9c2a17b0e4d5c6a7b8c9d0e1f2a3b4c5d6e7f8",
      SUBJECT: 'Fix the pager <!channel> & "$(rm -rf /)"',
      ACTOR: "ada",
      RUN_ID: "12345678901",
      RUN_URL:
        "https://github.com/durablehooks/durablehooks/actions/runs/12345678901",
      AT: "2026-12-01T12:04:31Z",
      ...values,
    },
  });
  return {
    code: ran.exitCode,
    out: ran.stdout.toString(),
    err: ran.stderr.toString(),
  };
};

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(NoticeMessage));

const at = DateTime.makeUnsafe("2026-12-01T12:04:31Z");
const common = {
  stage: "prod",
  runId: "12345678901",
  runUrl:
    "https://github.com/durablehooks/durablehooks/actions/runs/12345678901",
  commit: "3f9c2a1",
  subject: 'Fix the pager <!channel> & "$(rm -rf /)"',
  actor: "ada",
  at,
};

describe("deploy-notice.sh", () => {
  test("each workflow attempt has its own thread, shared by both ends", () => {
    const id = (kind: string, attempt: string) => {
      const notice = decode(run(kind, { GITHUB_RUN_ATTEMPT: attempt }).out);
      if (notice._tag !== "DeployStarted" && notice._tag !== "DeployEnded")
        throw new Error("Expected a deploy");
      return notice.runId;
    };
    expect(id("started", "2")).toBe(id("ended", "2"));
    expect(id("started", "1")).not.toBe(id("ended", "2"));
  });

  test("a deploy's start is a DeployStarted, the subject as it was, as text", () => {
    const { code, out } = run("started");

    expect(code).toBe(0);
    expect(decode(out)).toEqual(new DeployStarted(common));
  });

  test("its end is a DeployEnded, with the deploy step's outcome in the notice's words", () => {
    for (const [outcome, expected] of [
      ["success", "succeeded"],
      ["failure", "failed"],
      ["cancelled", "skipped"],
      ["skipped", "skipped"],
      ["", "skipped"],
    ] as const) {
      const { code, out } = run("ended", { OUTCOME: outcome });
      expect(code).toBe(0);
      expect(decode(out)).toEqual(
        new DeployEnded({ ...common, outcome: expected, hint: null }),
      );
    }
  });

  test("a failure Cloudflare refused carries its hint", () => {
    const { out } = run("ended", {
      OUTCOME: "failure",
      HINT: "cloudflare-refused",
    });

    expect(decode(out)).toEqual(
      new DeployEnded({
        ...common,
        outcome: "failed",
        hint: "cloudflare-refused",
      }),
    );
  });

  test("anything but started or ended is refused, and prints nothing", () => {
    const { code, out } = run("deployed");

    expect(code).toBe(2);
    expect(out).toBe("");
  });
});

describe("deploy.yml", () => {
  test("finds the queue by the name prod gives it, and sends what the script prints", async () => {
    const Steps = Schema.Struct({
      jobs: Schema.Struct({
        deploy: Schema.Struct({
          steps: Schema.Array(
            Schema.Struct({
              name: Schema.optional(Schema.String),
              env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
              run: Schema.optional(Schema.String),
            }),
          ),
        }),
      }),
    });
    const { jobs } = Schema.decodeUnknownSync(Steps)(
      Bun.YAML.parse(await Bun.file(workflow).text()),
    );
    const telling = jobs.deploy.steps.filter((step) =>
      step.name?.startsWith("Tell the notifier"),
    );

    expect(telling.map((step) => step.name)).toEqual([
      "Tell the notifier the deploy started",
      "Tell the notifier how it ended",
    ]);
    for (const step of telling) {
      expect(step.env?.["QUEUE_NAME"]).toBe(prodName);
      expect(step.run).toContain(".github/scripts/deploy-notice.sh");
      // CI holds no Slack token, and names no channel.
      expect(JSON.stringify(step)).not.toContain("SLACK");
    }
  });
});
