/**
 * GitHub's events, as its webhooks send them: the event's name in
 * `x-github-event` (an action, such as `opened`, is in the body), a fresh
 * `x-github-delivery`, the hook's identifiers, and GitHub's own
 * `user-agent`. The `x-hub-signature-256` header is made by the service.
 *
 * Every repository is `example-org/example-repo` and every person
 * `example-user`, at example.com.
 */
import { type Built, type Fixture, json } from "../Fixture.ts";
import type { Fresh } from "../Fresh.ts";

/**
 * The headers GitHub sends with an event of `name`, for one hook on the
 * repository `repositoryId`: the hook's target is that repository.
 */
const headers = (
  fresh: Fresh,
  name: string,
  hookId: number,
  repositoryId: number,
) => ({
  "content-type": "application/json",
  "user-agent": `GitHub-Hookshot/${fresh.hex(7)}`,
  "x-github-event": name,
  "x-github-delivery": fresh.uuid(),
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
];
