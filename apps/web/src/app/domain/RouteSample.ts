/** Dry-run the real filter and formatter without posting or storing anything. */
import * as Actions from "@durablehooks/routing/domain/Actions";
import { Repository } from "@durablehooks/routing/domain/GitHub";
import { Option } from "effect";

const sample = {
  workflow_run: {
    action: "completed",
    workflow_run: {
      id: 482,
      run_number: 482,
      run_attempt: 1,
      path: ".github/workflows/ci.yml",
      status: "completed",
      conclusion: "failure",
      event: "push",
    },
  },
  pull_request: { action: "opened", pull_request: { number: 42 } },
  pull_request_review: {
    action: "submitted",
    pull_request: { number: 42 },
    review: { id: 50, state: "approved" },
  },
  release: { action: "published", release: { id: 74 } },
  issues: { action: "opened", issue: { number: 12 } },
  star: { action: "created" },
  fork: { forkee: { id: 99 } },
};
export const preview = (
  filter: typeof Actions.filters.Type,
  repository = Repository.make("example/app"),
) => {
  const event =
    filter === "all"
      ? "pull_request"
      : filter === "failures"
        ? "workflow_run"
        : filter;
  const body = {
    ...sample[event],
    repository: { full_name: repository, stargazers_count: 50 },
  };
  return Option.match(Actions.match(filter, event, body, repository), {
    onSome: (notice) => notice.text,
    onNone: () => "No notification for this sample.",
  });
};
