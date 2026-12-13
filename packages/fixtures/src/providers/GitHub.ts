/**
 * GitHub's events, as its webhooks send them: the event's name in
 * `x-github-event` (an action, such as `opened`, is in the body), a fresh
 * `x-github-delivery`, the hook's identifiers, and GitHub's own
 * `user-agent`. The `x-hub-signature-256` header is made by the service.
 *
 * Every repository is `example-org/example-repo` and every person
 * `example-user`, at example.com.
 *
 * A GitHub Actions run comes as a pair: CI failing on its first attempt,
 * then the same run passing when rerun. Built from the same bytes (one
 * `--seed`, or `dh scenario github ci-rerun`), the two share the run, the
 * pull request and the repository, as GitHub's two deliveries do, while
 * each has a delivery ID of its own, so a handler that drops a repeated
 * delivery still sees the rerun. Their times tell one history, counted
 * back from the moment each is built: the run was made and failed, a
 * minute later it was rerun, and the rerun has just passed.
 */
import { type Built, type Fixture, json } from "../Fixture.ts";
import type { Fresh } from "../Fresh.ts";

/**
 * The headers GitHub sends with an event of `name`, for one hook on the
 * repository `repositoryId`: the hook's target is that repository. The
 * delivery ID is the `delivery`th drawn from here, so a later delivery of
 * the same thing, built from the same bytes, has its own.
 */
const headers = (
  fresh: Fresh,
  name: string,
  hookId: number,
  repositoryId: number,
  delivery = 1,
) => ({
  "content-type": "application/json",
  "user-agent": `GitHub-Hookshot/${fresh.hex(7)}`,
  "x-github-event": name,
  "x-github-delivery":
    Array.from({ length: delivery }, () => fresh.uuid()).at(-1) ?? "",
  "x-github-hook-id": String(hookId),
  "x-github-hook-installation-target-type": "repository",
  "x-github-hook-installation-target-id": String(repositoryId),
});

const user = (fresh: Fresh) => ({
  login: "example-user",
  id: fresh.digits(8),
  type: "User",
  html_url: "https://github.com/example-user",
});

const repository = (fresh: Fresh) => ({
  id: fresh.digits(9),
  name: "example-repo",
  full_name: "example-org/example-repo",
  private: false,
  owner: {
    login: "example-org",
    id: fresh.digits(8),
    type: "Organization",
    html_url: "https://github.com/example-org",
  },
  html_url: "https://github.com/example-org/example-repo",
  default_branch: "main",
});

/** An event of `name` with `payload`, for a hook of its own. */
const event = (
  fresh: Fresh,
  name: string,
  payload: (hookId: number) => Record<string, unknown>,
): Built => {
  const hookId = fresh.digits(9);
  const repo = repository(fresh);
  return {
    headers: headers(fresh, name, hookId, repo.id),
    body: json({
      ...payload(hookId),
      repository: repo,
      sender: user(fresh),
    }),
  };
};

/** How a run of the CI workflow ended, and on which attempt. */
interface Completed {
  readonly attempt: 1 | 2;
  readonly conclusion: "failure" | "success";
}

// The run's history, in seconds: the first attempt took 4m 12s, the rerun
// started a minute after it ended and took 3m 58s.
const firstTook = 252;
const rerunAfter = 60;
const rerunTook = 238;

/**
 * When each attempt started and ended, in seconds before the rerun ended,
 * which is when the pair is built: the first attempt is delivered as
 * having ended a while ago, and both say the run was made when its first
 * attempt started.
 */
const timeline = {
  created: firstTook + rerunAfter + rerunTook,
  1: {
    started: firstTook + rerunAfter + rerunTook,
    ended: rerunAfter + rerunTook,
  },
  2: { started: rerunTook, ended: 0 },
} as const;

/**
 * The CI workflow's run on a pull request, completed. Everything that
 * names the run is drawn before anything that names this attempt, in the
 * same order whatever the attempt, so the same bytes give the same run.
 */
const workflowRun = (fresh: Fresh, completed: Completed): Built => {
  const hookId = fresh.digits(9);
  const repo = repository(fresh);
  const runId = fresh.digits(10);
  const runNumber = fresh.digits(3);
  const workflowId = fresh.digits(8);
  const checkSuiteId = fresh.digits(10);
  const pullNumber = fresh.digits(3);
  const headSha = fresh.hex(40);
  const baseSha = fresh.hex(40);
  const actor = user(fresh);
  const path = ".github/workflows/ci.yml";
  const runUrl = `https://github.com/example-org/example-repo/actions/runs/${runId}`;
  const { attempt, conclusion } = completed;
  const { started, ended } = timeline[attempt];
  return {
    headers: headers(fresh, "workflow_run", hookId, repo.id, attempt),
    body: json({
      action: "completed",
      workflow_run: {
        id: runId,
        name: "CI",
        display_title: "Add a feature",
        path,
        workflow_id: workflowId,
        check_suite_id: checkSuiteId,
        head_branch: "add-a-feature",
        head_sha: headSha,
        event: "pull_request",
        status: "completed",
        conclusion,
        run_number: runNumber,
        run_attempt: attempt,
        run_started_at: fresh.isoBefore(started),
        created_at: fresh.isoBefore(timeline.created),
        updated_at: fresh.isoBefore(ended),
        html_url: runUrl,
        previous_attempt_url:
          attempt > 1
            ? `https://api.github.com/repos/example-org/example-repo/actions/runs/${runId}/attempts/${attempt - 1}`
            : null,
        pull_requests: [
          {
            number: pullNumber,
            head: {
              ref: "add-a-feature",
              sha: headSha,
              repo: { id: repo.id, name: repo.name },
            },
            base: {
              ref: "main",
              sha: baseSha,
              repo: { id: repo.id, name: repo.name },
            },
          },
        ],
        actor,
        triggering_actor: actor,
        repository: { id: repo.id, full_name: repo.full_name },
      },
      workflow: {
        id: workflowId,
        name: "CI",
        path,
        state: "active",
      },
      repository: repo,
      sender: actor,
    }),
  };
};

const author = {
  name: "Example User",
  email: "user@example.com",
  username: "example-user",
};

export const githubFixtures: ReadonlyArray<Fixture> = [
  {
    provider: "github",
    event: "ping",
    description: "The hook was made: GitHub checks the address answers",
    build: (fresh) =>
      event(fresh, "ping", (hookId) => ({
        zen: "Design for failure.",
        hook_id: hookId,
        hook: {
          type: "Repository",
          id: hookId,
          name: "web",
          active: true,
          events: ["push", "pull_request", "issues"],
          config: {
            content_type: "json",
            insecure_ssl: "0",
            url: "https://example.com/webhooks",
          },
          created_at: fresh.iso,
          updated_at: fresh.iso,
        },
      })),
  },
  {
    provider: "github",
    event: "push",
    description: "One commit was pushed to main",
    build: (fresh) => {
      const before = fresh.hex(40);
      const after = fresh.hex(40);
      const commit = {
        id: after,
        tree_id: fresh.hex(40),
        distinct: true,
        message: "Update the README",
        timestamp: fresh.iso,
        url: `https://github.com/example-org/example-repo/commit/${after}`,
        author,
        committer: author,
        added: [],
        removed: [],
        modified: ["README.md"],
      };
      return event(fresh, "push", () => ({
        ref: "refs/heads/main",
        before,
        after,
        created: false,
        deleted: false,
        forced: false,
        base_ref: null,
        compare: `https://github.com/example-org/example-repo/compare/${before.slice(0, 12)}...${after.slice(0, 12)}`,
        commits: [commit],
        head_commit: commit,
        pusher: { name: "example-user", email: "user@example.com" },
      }));
    },
  },
  {
    provider: "github",
    event: "pull_request.opened",
    description: "A pull request was opened against main",
    build: (fresh) =>
      event(fresh, "pull_request", () => {
        const number = fresh.digits(3);
        return {
          action: "opened",
          number,
          pull_request: {
            id: fresh.digits(10),
            number,
            state: "open",
            title: "Add a feature",
            body: "A test pull request, sent by Durablehooks.",
            user: user(fresh),
            html_url: `https://github.com/example-org/example-repo/pull/${number}`,
            draft: false,
            merged: false,
            head: { ref: "add-a-feature", sha: fresh.hex(40) },
            base: { ref: "main", sha: fresh.hex(40) },
            created_at: fresh.iso,
            updated_at: fresh.iso,
          },
        };
      }),
  },
  {
    provider: "github",
    event: "issues.opened",
    description: "An issue was opened",
    build: (fresh) =>
      event(fresh, "issues", () => {
        const number = fresh.digits(3);
        return {
          action: "opened",
          issue: {
            id: fresh.digits(10),
            number,
            title: "Something is not right",
            body: "A test issue, sent by Durablehooks.",
            state: "open",
            user: user(fresh),
            labels: [],
            html_url: `https://github.com/example-org/example-repo/issues/${number}`,
            created_at: fresh.iso,
            updated_at: fresh.iso,
          },
        };
      }),
  },
  {
    provider: "github",
    event: "workflow_run.completed",
    description: "CI failed on a pull request, on the run's first attempt",
    build: (fresh) => workflowRun(fresh, { attempt: 1, conclusion: "failure" }),
  },
  {
    provider: "github",
    event: "workflow_run.completed.rerun",
    description: "The same CI run passed when rerun: attempt 2, a new delivery",
    build: (fresh) => workflowRun(fresh, { attempt: 2, conclusion: "success" }),
  },
];
