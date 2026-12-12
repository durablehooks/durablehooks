/** Which GitHub events become Slack notifications, with what keys and links,
 * and that nothing a contributor writes reaches the message. */
import { describe, expect, test } from "bun:test";
import { notification } from "./events.js";

const REPO = "acme/widgets";
const repository = { id: 77, full_name: "Acme/Widgets", stargazers_count: 41 };
const hostile = "<!channel> <@U123> <https://evil.example|click>";

const run = (overrides = {}) => ({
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

const pr = (action, overrides = {}) => ({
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
    expect(notification("workflow_run", run(), REPO)).toEqual({
      key: "github:ci:9001:1:failure",
      text: "CI failed on pull request #12: run #482 after 4m 12s",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/1",
      threadKey: "github:ci:9001",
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
    expect(notification("workflow_run", event, REPO)).toEqual({
      key: "github:ci:9001:2:timed_out",
      text: "CI timed out in the merge queue: run #482, attempt 2 after 1h 2m",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/2",
      threadKey: "github:ci:9001",
    });
  });

  test("a successful rerun is a recovery in the same thread", () => {
    const failed = notification("workflow_run", run(), REPO);
    const passed = notification(
      "workflow_run",
      run({ conclusion: "success", run_attempt: 2 }),
      REPO,
    );
    expect(passed).toEqual({
      key: "github:ci:9001:2:recovered",
      text: "CI recovered on pull request #12: run #482, attempt 2 in 4m 12s",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/2",
      threadKey: "github:ci:9001",
      recovery: true,
    });
    expect(passed.threadKey).toBe(failed.threadKey);
    expect(passed.key).not.toBe(failed.key);
  });

  test("a first pass, a cancellation and a run in progress say nothing", () => {
    expect(
      notification("workflow_run", run({ conclusion: "success" }), REPO),
    ).toBeNull();
    expect(
      notification("workflow_run", run({ conclusion: "cancelled" }), REPO),
    ).toBeNull();
    expect(
      notification("workflow_run", { ...run(), action: "in_progress" }, REPO),
    ).toBeNull();
    expect(
      notification(
        "workflow_run",
        run({ status: "in_progress", conclusion: null }),
        REPO,
      ),
    ).toBeNull();
  });

  test("a pull request from another repository is not named", () => {
    const event = run({
      pull_requests: [{ number: 5, base: { repo: { id: 999 } } }],
    });
    expect(notification("workflow_run", event, REPO)?.text).toBe(
      "CI failed on a pull request: run #482 after 4m 12s",
    );
  });

  test("an unreliable duration is left out", () => {
    const backwards = run({ updated_at: "2026-12-12T09:00:00Z" });
    expect(notification("workflow_run", backwards, REPO)?.text).toBe(
      "CI failed on pull request #12: run #482",
    );
    const missing = run({ run_started_at: undefined });
    expect(notification("workflow_run", missing, REPO)?.text).toBe(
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
      expect(notification("workflow_run", run(overrides), REPO)).toBeNull();
    expect(
      notification("workflow_run", { ...run(), workflow_run: null }, REPO),
    ).toBeNull();
  });
});

describe("deploy", () => {
  const deploy = (overrides) =>
    run({
      path: ".github/workflows/deploy.yml",
      event: "push",
      head_branch: "main",
      pull_requests: [],
      ...overrides,
    });

  test("a failed workflow does not claim production failed", () => {
    expect(notification("workflow_run", deploy({}), REPO)).toEqual({
      key: "github:deploy:9001:1:failure",
      text: "Deploy workflow failed on main: run #482 after 4m 12s. Production may not have changed.",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/1",
      threadKey: "github:deploy:9001",
    });
  });

  test("a passing Deploy workflow and its rerun share a thread", () => {
    expect(
      notification("workflow_run", deploy({ conclusion: "success" }), REPO),
    ).toEqual({
      key: "github:deploy:9001:1:success",
      text: "Deploy workflow passed on main: run #482 in 4m 12s",
      url: "https://github.com/acme/widgets/actions/runs/9001/attempts/1",
      threadKey: "github:deploy:9001",
    });
    const rerun = notification(
      "workflow_run",
      deploy({
        conclusion: "success",
        run_attempt: 3,
        event: "workflow_dispatch",
      }),
      REPO,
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
      expect(notification("workflow_run", deploy(overrides), REPO)).toBeNull();
  });
});

describe("pull requests", () => {
  test("opened and merged share a thread", () => {
    expect(notification("pull_request", pr("opened"), REPO)).toEqual({
      key: "github:pr:12:opened",
      text: "Pull request #12 opened",
      url: "https://github.com/acme/widgets/pull/12",
      threadKey: "github:pr:12",
    });
    expect(
      notification("pull_request", pr("closed", { merged: true }), REPO),
    ).toEqual({
      key: "github:pr:12:merged",
      text: "Pull request #12 merged",
      url: "https://github.com/acme/widgets/pull/12",
      threadKey: "github:pr:12",
    });
    expect(
      notification("pull_request", pr("opened", { draft: true }), REPO)?.text,
    ).toBe("Draft pull request #12 opened");
  });

  test("closed unmerged, edits, bots and mismatched numbers say nothing", () => {
    expect(notification("pull_request", pr("closed"), REPO)).toBeNull();
    expect(notification("pull_request", pr("synchronize"), REPO)).toBeNull();
    expect(
      notification(
        "pull_request",
        pr("opened", { user: { login: "x[bot]", type: "Bot" } }),
        REPO,
      ),
    ).toBeNull();
    expect(
      notification("pull_request", { ...pr("opened"), number: 13 }, REPO),
    ).toBeNull();
  });

  test("approvals and requested changes are posted, comments are not", () => {
    const reviewed = (state, user = { type: "User" }) => ({
      ...pr("submitted"),
      review: { id: 3003, state, body: hostile, user },
    });
    expect(
      notification("pull_request_review", reviewed("approved"), REPO),
    ).toEqual({
      key: "github:review:3003",
      text: "Pull request #12: approved",
      url: "https://github.com/acme/widgets/pull/12",
      threadKey: "github:pr:12",
    });
    expect(
      notification("pull_request_review", reviewed("changes_requested"), REPO)
        ?.text,
    ).toBe("Pull request #12: changes requested");
    expect(
      notification("pull_request_review", reviewed("commented"), REPO),
    ).toBeNull();
    expect(
      notification(
        "pull_request_review",
        reviewed("approved", { type: "Bot" }),
        REPO,
      ),
    ).toBeNull();
  });
});

describe("other events", () => {
  test("a published release", () => {
    const event = (prerelease) => ({
      action: "published",
      repository,
      release: { id: 55, tag_name: hostile, name: hostile, prerelease },
    });
    expect(notification("release", event(false), REPO)).toEqual({
      key: "github:release:55:published",
      text: "Release published",
      url: "https://github.com/acme/widgets/releases",
    });
    expect(notification("release", event(true), REPO)?.text).toBe(
      "Pre-release published",
    );
    expect(
      notification("release", { ...event(false), action: "created" }, REPO),
    ).toBeNull();
  });

  test("an opened issue", () => {
    const event = {
      action: "opened",
      repository,
      issue: { number: 8, title: hostile, user: { type: "User" } },
    };
    expect(notification("issues", event, REPO)).toEqual({
      key: "github:issue:8:opened",
      text: "Issue #8 opened",
      url: "https://github.com/acme/widgets/issues/8",
    });
    expect(
      notification("issues", { ...event, action: "edited" }, REPO),
    ).toBeNull();
  });

  test("a star is keyed by the total, not by who gave it", () => {
    const event = {
      action: "created",
      repository,
      sender: { id: 4242, login: hostile },
    };
    expect(notification("star", event, REPO)).toEqual({
      key: "github:star:41",
      text: "New star: 41 in total",
      url: "https://github.com/acme/widgets/stargazers",
    });
    expect(
      notification("star", { ...event, action: "deleted" }, REPO),
    ).toBeNull();
  });

  test("a fork", () => {
    const event = {
      repository,
      forkee: { id: 606, full_name: hostile },
    };
    expect(notification("fork", event, REPO)).toEqual({
      key: "github:fork:606",
      text: "Repository forked",
      url: "https://github.com/acme/widgets/forks",
    });
    expect(notification("fork", { repository }, REPO)).toBeNull();
  });
});

describe("trust", () => {
  test("another repository, an unknown event or a malformed body say nothing", () => {
    const elsewhere = { ...run(), repository: { full_name: "other/widgets" } };
    expect(notification("workflow_run", elsewhere, REPO)).toBeNull();
    expect(notification("push", run(), REPO)).toBeNull();
    expect(notification("constructor", run(), REPO)).toBeNull();
    expect(notification("workflow_run", null, REPO)).toBeNull();
    expect(notification("workflow_run", "{}", REPO)).toBeNull();
    expect(notification("workflow_run", {}, REPO)).toBeNull();
  });

  test("the header picks a handler, the body must still match it", () => {
    expect(notification("pull_request", run(), REPO)).toBeNull();
    expect(notification("workflow_run", pr("opened"), REPO)).toBeNull();
  });

  test("no contributor text or payload link reaches a message", () => {
    const all = [
      notification("workflow_run", run(), REPO),
      notification("pull_request", pr("opened"), REPO),
      notification("pull_request", pr("closed", { merged: true }), REPO),
    ];
    for (const message of all) {
      expect(message).not.toBeNull();
      for (const value of Object.values(message))
        if (typeof value === "string") {
          expect(value).not.toMatch(/[<>@]|evil/);
        }
      expect(message.url.startsWith("https://github.com/acme/widgets/")).toBe(
        true,
      );
    }
  });

  test("a malformed repository setting is refused", () => {
    for (const bad of [
      "acme",
      "acme/",
      "/widgets",
      "acme/widgets/x",
      "a b/c",
      "acme/..",
      undefined,
    ])
      expect(() => notification("workflow_run", run(), bad)).toThrow(TypeError);
  });
});
