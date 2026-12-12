/**
 * What a deploy's two notices say (`Wording.ts`): its start names the
 * stage, the commit, its subject and who pushed it, with a link to the
 * run; its end says how it ended in the same words, never as deployed
 * when it was not, and when Cloudflare refused part of it, what to do. The
 * subject and the actor are escaped, so a commit message cannot mention
 * anyone. Each end adds its outcome to the start's message
 * (`noteOf`).
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { Facts } from "../src/domain/Facts.ts";
import { DeployEnded, DeployStarted } from "../src/domain/Notice.ts";
import { Context, Section } from "../src/domain/SlackMessage.ts";
import { messageOf, noteOf } from "../src/domain/Wording.ts";

const at = DateTime.makeUnsafe("2026-12-01T12:04:31Z");

const deploy = {
  stage: "prod",
  runId: "12345678901",
  runUrl:
    "https://github.com/durablehooks/durablehooks/actions/runs/12345678901",
  commit: "3f9c2a1",
  subject: "Fix the pager <!channel> & more",
  actor: "ada",
  at,
};

const ended = (
  outcome: DeployEnded["outcome"],
  hint: DeployEnded["hint"] = null,
) => new DeployEnded({ ...deploy, outcome, hint });

describe("a deploy", () => {
  test("its start names the commit, its subject escaped, who pushed it, and links to the run", () => {
    const message = messageOf(new DeployStarted(deploy), Facts.none);

    expect(message.text).toBe(
      "Deployment to prod started: `3f9c2a1` Fix the pager &lt;!channel&gt; &amp; more, pushed by ada",
    );
    expect(message.blocks.at(-1)).toEqual(
      new Context({
        elements: [
          "<https://github.com/durablehooks/durablehooks/actions/runs/12345678901|Check deployment status> · 2026-12-01 12:04 UTC",
        ],
      }),
    );
  });

  test("its end says how it ended, never as deployed when it was not", () => {
    expect(
      (["succeeded", "failed", "skipped"] as const).map(
        (outcome) => messageOf(ended(outcome), Facts.none).text,
      ),
    ).toEqual([
      "prod deployed: `3f9c2a1` Fix the pager &lt;!channel&gt; &amp; more, pushed by ada",
      "prod failed to deploy: `3f9c2a1` Fix the pager &lt;!channel&gt; &amp; more, pushed by ada",
      "prod was not deployed: an earlier step failed or the run was cancelled: `3f9c2a1` Fix the pager &lt;!channel&gt; &amp; more, pushed by ada",
    ]);
  });

  test("a failure Cloudflare refused says CI's token may lack a permission", () => {
    const message = messageOf(
      ended("failed", "cloudflare-refused"),
      Facts.none,
    );

    expect(message.blocks[1]).toEqual(
      new Section({
        text: "Cloudflare refused part of it: CI's token may lack a permission the stack now needs. Add it in bootstrap/src/CiDeployToken.ts and run the bootstrap (CONTRIBUTING.md).",
      }),
    );
    expect(messageOf(ended("failed"), Facts.none).blocks).toHaveLength(2);
  });

  test("its end notes how it ended on the start's message", () => {
    expect(
      (["succeeded", "failed", "skipped"] as const).map((outcome) =>
        noteOf(ended(outcome), Facts.none),
      ),
    ).toEqual([
      "Deployed at 2026-12-01 12:04 UTC",
      "Failed to deploy at 2026-12-01 12:04 UTC",
      "Not deployed at 2026-12-01 12:04 UTC",
    ]);
    expect(noteOf(new DeployStarted(deploy), Facts.none)).toBeNull();
  });
});
