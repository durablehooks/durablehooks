/** Which GitHub events become Slack notifications, with what keys and links,
 * and that nothing a contributor writes reaches the message. */
import { describe, expect, test } from "bun:test";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Fresh from "@durablehooks/fixtures/Fresh";
import { DateTime, Exit, Option, Schema } from "effect";
import { notification, Repository } from "../src/GitHub.ts";

const REPO = Schema.decodeUnknownSync(Repository)("acme/widgets");
const repository = { id: 77, full_name: "Acme/Widgets", stargazers_count: 41 };
const hostile = "<!channel> <@U123> <https://evil.example|click>";

/** The message, or null when the event says nothing. */
const message = (event: string, payload: unknown) =>
  Option.getOrNull(notification(event, payload, REPO));

const run = (overrides: Record<string, unknown> = {}) => ({
  action: "completed",
  repository,
  workflow_run: {
    id: 9001,
    run_number: 482,
    run_attempt: 1,
    path: ".github/workflows/ci.yml",
    name: hostile,
    display_title: hostile,
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    head_branch: hostile,
    html_url: "https://evil.example/run",
    run_started_at: "2026-12-12T10:00:00Z",
    updated_at: "2026-12-12T10:04:12Z",
    pull_requests: [{ number: 12, base: { repo: { id: 77 } } }],
    ...overrides,
  },
});

const pr = (action: string, overrides: Record<string, unknown> = {}) => ({
  action,
  number: 12,
  repository,
  pull_request: {
    number: 12,
    title: hostile,
    body: hostile,
    html_url: "https://evil.example/pr",
    user: { login: "someone", type: "User" },
    draft: false,
    merged: false,
    ...overrides,
  },
});

describe("CI", () => {
  test("a failed run names the pull request, run, attempt and duration", () => {
    expect(message("workflow_run", run())).toEqual({
      key: "github:ci:9001:1:failure",
      text: "CI failed on pull request #12: run #482 after 4m 12s",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/1",
      threadKey: "github:ci:9001",
      attempt: 1,
    });
  });

  test("a timeout in the merge queue on a second attempt", () => {
    const event = run({
      event: "merge_group",
      conclusion: "timed_out",
      run_attempt: 2,
      pull_requests: [],
      updated_at: "2026-12-12T11:02:03Z",
    });
    expect(message("workflow_run", event)).toEqual({
      key: "github:ci:9001:2:timed_out",
      text: "CI timed out in the merge queue: run #482, attempt 2 after 1h 2m",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/2",
      threadKey: "github:ci:9001",
      attempt: 2,
    });
  });

  test("a successful rerun is a recovery in the same thread", () => {
    const failed = message("workflow_run", run());
    const passed = message(
      "workflow_run",
      run({ conclusion: "success", run_attempt: 2 }),
    );
    expect(passed).toEqual({
      key: "github:ci:9001:2:recovered",
      text: "CI recovered on pull request #12: run #482, attempt 2 in 4m 12s",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/2",
      threadKey: "github:ci:9001",
      attempt: 2,
      recovery: true,
    });
    expect(passed?.threadKey).toBe(failed?.threadKey);
    expect(passed?.key).not.toBe(failed?.key);
  });

  // What `dh scenario github ci-rerun` sends, or the two events with one
  // --seed: the bundled fixtures, built from the same bytes.
  test("dh trigger's failed run and its rerun are a failure and its recovery", () => {
    const at = DateTime.makeUnsafe("2026-12-12T10:04:12Z");
    const bytes = new Uint8Array(1024).map(
      (_, index) => (index * 53 + 7) % 256,
    );
    const sent = (event: string) => {
      const fixture = Option.getOrThrow(Fixtures.find("github", event));
      const built = fixture.build(Fresh.make(at, bytes));
      return Option.getOrThrow(
        notification(
          built.headers["x-github-event"] ?? "",
          JSON.parse(built.body),
          Schema.decodeUnknownSync(Repository)("example-org/example-repo"),
        ),
      );
    };
    const failed = sent("workflow_run.completed");
    const recovered = sent("workflow_run.completed.rerun");
    expect(failed.text).toMatch(
      /^CI failed on pull request #\d+: run #\d+ after 4m 12s$/,
    );
    expect(failed.attempt).toBe(1);
    expect(recovered.text).toMatch(
      /^CI recovered on pull request #\d+: run #\d+, attempt 2 in 3m 58s$/,
    );
    expect(recovered).toMatchObject({ attempt: 2, recovery: true });
    expect(recovered.threadKey).toBe(failed.threadKey);
    expect(recovered.key).not.toBe(failed.key);
  });

  test("a first pass, a cancellation and a run in progress say nothing", () => {
    expect(message("workflow_run", run({ conclusion: "success" }))).toBeNull();
    expect(
      message("workflow_run", run({ conclusion: "cancelled" })),
    ).toBeNull();
    expect(
      message("workflow_run", { ...run(), action: "in_progress" }),
    ).toBeNull();
    expect(
      message("workflow_run", run({ status: "in_progress", conclusion: null })),
    ).toBeNull();
  });

  test("a pull request from another repository is not named", () => {
    const event = run({
      pull_requests: [{ number: 5, base: { repo: { id: 999 } } }],
    });
    expect(message("workflow_run", event)?.text).toBe(
      "CI failed on a pull request: run #482 after 4m 12s",
    );
  });

  test("a run listing several or malformed pull requests names none", () => {
    for (const pull_requests of [
      [
        { number: 12, base: { repo: { id: 77 } } },
        { number: 13, base: { repo: { id: 77 } } },
      ],
      [{ number: "12", base: { repo: { id: 77 } } }],
      "12",
    ])
      expect(message("workflow_run", run({ pull_requests }))?.text).toBe(
        "CI failed on a pull request: run #482 after 4m 12s",
      );
  });

  test("an unreliable duration is left out", () => {
    const backwards = run({ updated_at: "2026-12-12T09:00:00Z" });
    expect(message("workflow_run", backwards)?.text).toBe(
      "CI failed on pull request #12: run #482",
    );
    const missing = run({ run_started_at: undefined });
    expect(message("workflow_run", missing)?.text).toBe(
      "CI failed on pull request #12: run #482",
    );
    const garbled = run({ run_started_at: "yesterday" });
    expect(message("workflow_run", garbled)?.text).toBe(
      "CI failed on pull request #12: run #482",
    );
    const days = run({ updated_at: "2026-12-16T10:00:00Z" });
    expect(message("workflow_run", days)?.text).toBe(
      "CI failed on pull request #12: run #482",
    );
  });

  test("another workflow and malformed runs say nothing", () => {
    for (const overrides of [
      { path: ".github/workflows/codeql.yml" },
      { id: "9001" },
      { id: -1 },
      { run_number: 1.5 },
      { run_attempt: 0 },
      { event: "schedule" },
    ])
      expect(message("workflow_run", run(overrides))).toBeNull();
    expect(
      message("workflow_run", { ...run(), workflow_run: null }),
    ).toBeNull();
  });
});

describe("deploy", () => {
  const deploy = (overrides: Record<string, unknown>) =>
    run({
      path: ".github/workflows/deploy.yml",
      event: "push",
      head_branch: "main",
      pull_requests: [],
      ...overrides,
    });

  test("a failed workflow does not claim production failed", () => {
    expect(message("workflow_run", deploy({}))).toEqual({
      key: "github:deploy:9001:1:failure",
      text: "Deploy workflow failed on main: run #482 after 4m 12s. Production may not have changed.",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/1",
      threadKey: "github:deploy:9001",
    });
  });

  test("a passing Deploy workflow and its rerun share a thread", () => {
    expect(message("workflow_run", deploy({ conclusion: "success" }))).toEqual({
      key: "github:deploy:9001:1:success",
      text: "Deploy workflow passed on main: run #482 in 4m 12s",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/1",
      threadKey: "github:deploy:9001",
    });
    const rerun = message(
      "workflow_run",
      deploy({
        conclusion: "success",
        run_attempt: 3,
        event: "workflow_dispatch",
        path: ".github/workflows/deploy.yml@refs/heads/main",
      }),
    );
    expect(rerun?.key).toBe("github:deploy:9001:3:success");
    expect(rerun?.threadKey).toBe("github:deploy:9001");
    expect(rerun?.recovery).toBeUndefined();
  });

  test("runs off main, cancelled or skipped say nothing", () => {
    for (const overrides of [
      { head_branch: "feature", conclusion: "success" },
      { event: "pull_request" },
      { conclusion: "cancelled" },
      { conclusion: "skipped" },
    ])
      expect(message("workflow_run", deploy(overrides))).toBeNull();
  });
});

describe("pull requests", () => {
  test("opened and merged share a thread", () => {
    expect(message("pull_request", pr("opened"))).toEqual({
      key: "github:pr:12:opened",
      text: "Pull request #12 opened",
      url: "https://github.com/acme/widgets/pull/12",
      threadKey: "github:pr:12",
    });
    expect(message("pull_request", pr("closed", { merged: true }))).toEqual({
      key: "github:pr:12:merged",
      text: "Pull request #12 merged",
      url: "https://github.com/acme/widgets/pull/12",
      threadKey: "github:pr:12",
    });
    expect(message("pull_request", pr("opened", { draft: true }))?.text).toBe(
      "Draft pull request #12 opened",
    );
  });

  test("closed unmerged, edits, bots and mismatched numbers say nothing", () => {
    expect(message("pull_request", pr("closed"))).toBeNull();
    expect(message("pull_request", pr("synchronize"))).toBeNull();
    expect(
      message(
        "pull_request",
        pr("opened", { user: { login: "x[bot]", type: "Bot" } }),
      ),
    ).toBeNull();
    expect(message("pull_request", { ...pr("opened"), number: 13 })).toBeNull();
  });

  test("approvals and requested changes are posted, comments are not", () => {
    const reviewed = (state: string, user: unknown = { type: "User" }) => ({
      ...pr("submitted"),
      review: { id: 3003, state, body: hostile, user },
    });
    expect(message("pull_request_review", reviewed("approved"))).toEqual({
      key: "github:review:3003",
      text: "Pull request #12: approved",
      url: "https://github.com/acme/widgets/pull/12",
      threadKey: "github:pr:12",
    });
    expect(
      message("pull_request_review", reviewed("changes_requested"))?.text,
    ).toBe("Pull request #12: changes requested");
    expect(message("pull_request_review", reviewed("commented"))).toBeNull();
    expect(
      message("pull_request_review", reviewed("approved", { type: "Bot" })),
    ).toBeNull();
  });
});

describe("other events", () => {
  test("a published release", () => {
    const event = (prerelease: boolean, draft = false) => ({
      action: "published",
      repository,
      release: { id: 55, tag_name: hostile, name: hostile, prerelease, draft },
    });
    expect(message("release", event(false))).toEqual({
      key: "github:release:55:published",
      text: "Release published",
      url: "https://github.com/acme/widgets/releases",
    });
    expect(message("release", event(true))?.text).toBe("Pre-release published");
    expect(
      message("release", { ...event(false), action: "created" }),
    ).toBeNull();
    expect(message("release", event(false, true))).toBeNull();
  });

  test("an opened issue", () => {
    const event = {
      action: "opened",
      repository,
      issue: { number: 8, title: hostile, user: { type: "User" } },
    };
    expect(message("issues", event)).toEqual({
      key: "github:issue:8:opened",
      text: "Issue #8 opened",
      url: "https://github.com/acme/widgets/issues/8",
    });
    expect(message("issues", { ...event, action: "edited" })).toBeNull();
    expect(
      message("issues", {
        ...event,
        issue: { ...event.issue, pull_request: { url: hostile } },
      }),
    ).toBeNull();
    expect(
      message("issues", {
        ...event,
        issue: { ...event.issue, user: { type: "Bot" } },
      }),
    ).toBeNull();
  });

  test("a star is keyed by the total, not by who gave it", () => {
    const event = {
      action: "created",
      repository,
      sender: { id: 4242, login: hostile },
    };
    expect(message("star", event)).toEqual({
      key: "github:star:41",
      text: "New star: 41 in total",
      url: "https://github.com/acme/widgets/stargazers",
    });
    expect(message("star", { ...event, action: "deleted" })).toBeNull();
  });

  test("a fork", () => {
    const event = {
      repository,
      forkee: { id: 606, full_name: hostile },
    };
    expect(message("fork", event)).toEqual({
      key: "github:fork:606",
      text: "Repository forked",
      url: "https://github.com/acme/widgets/forks",
    });
    expect(message("fork", { repository })).toBeNull();
  });
});

describe("trust", () => {
  test("another repository, an unknown event or a malformed body say nothing", () => {
    const elsewhere = { ...run(), repository: { full_name: "other/widgets" } };
    expect(message("workflow_run", elsewhere)).toBeNull();
    expect(message("push", run())).toBeNull();
    expect(message("constructor", run())).toBeNull();
    expect(message("workflow_run", null)).toBeNull();
    expect(message("workflow_run", "{}")).toBeNull();
    expect(message("workflow_run", {})).toBeNull();
  });

  test("the header picks a handler, the body must still match it", () => {
    expect(message("pull_request", run())).toBeNull();
    expect(message("workflow_run", pr("opened"))).toBeNull();
  });

  test("no contributor text or payload link reaches a message", () => {
    const all = [
      message("workflow_run", run()),
      message("pull_request", pr("opened")),
      message("pull_request", pr("closed", { merged: true })),
    ];
    for (const sent of all) {
      expect(sent).not.toBeNull();
      for (const value of Object.values(sent!))
        if (typeof value === "string") {
          expect(value).not.toMatch(/[<>@]|evil/);
        }
      expect(sent!.url.startsWith("https://github.com/acme/widgets/")).toBe(
        true,
      );
    }
  });

  test("a malformed repository setting is refused", () => {
    const decode = Schema.decodeUnknownExit(Repository);
    for (const bad of [
      "acme",
      "acme/",
      "/widgets",
      "acme/widgets/x",
      "a b/c",
      "acme/.",
      "acme/..",
      "-acme/widgets",
      `${"a".repeat(40)}/widgets`,
      undefined,
    ])
      expect(Exit.isFailure(decode(bad))).toBe(true);
    for (const good of [
      "acme/widgets",
      "Acme-Co/widgets.js",
      "acme/.github",
      `${"a".repeat(39)}/${"w".repeat(100)}`,
    ])
      expect(Exit.isSuccess(decode(good))).toBe(true);
  });
});
