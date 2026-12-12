/** Turn one GitHub webhook into at most one Slack notification. Messages are
 * fixed text: titles, branch names, logins and bodies never reach Slack, so
 * nobody can post a mention or a link through a pull request. Links are built
 * from the configured repository and numeric IDs, never from payload URLs.
 * Keys come from the body's own identifiers, so a redelivery of the same
 * event, with a new delivery header, still maps to the key already sent. */

const CI = ".github/workflows/ci.yml";
const DEPLOY = ".github/workflows/deploy.yml";
const FAILED = new Map([
  ["failure", "failed"],
  ["timed_out", "timed out"],
  ["startup_failure", "could not start"],
]);
const REVIEWS = new Map([
  ["approved", "approved"],
  ["changes_requested", "changes requested"],
]);
// Omit implausible durations for these two workflows.
const LONGEST_RUN = 72 * 60 * 60 * 1000;

const id = (value) => Number.isSafeInteger(value) && value > 0;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const object = (value) => typeof value === "object" && value !== null;
const bot = (user) => object(user) && user.type === "Bot";

function duration(run) {
  const start = Date.parse(run.run_started_at);
  const end = Date.parse(run.updated_at);
  const elapsed = end - start;
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > LONGEST_RUN)
    return undefined;
  const seconds = Math.round(elapsed / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${rest}s`;
  return `${rest}s`;
}

/** The single pull request a run belongs to, only when it is one of this
 * repository's. GitHub can list a fork's pull requests that share a branch
 * name, and lists none for a pull request from a fork. */
function pullRequest(run, repository) {
  const requests = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  if (requests.length !== 1) return undefined;
  const [request] = requests;
  return object(request) &&
    id(request.number) &&
    id(repository.id) &&
    request.base?.repo?.id === repository.id
    ? request.number
    : undefined;
}

function where(run, repository) {
  switch (run.event) {
    case "pull_request": {
      const number = pullRequest(run, repository);
      return number ? `on pull request #${number}` : "on a pull request";
    }
    case "merge_group":
      return "in the merge queue";
    case "workflow_dispatch":
      return "on a manual run";
    case "push":
      return "on a push";
    default:
      return undefined;
  }
}

function detail(run, took, preposition) {
  const parts = [`run #${run.run_number}`];
  if (run.run_attempt > 1) parts.push(`attempt ${run.run_attempt}`);
  const time = took ? ` ${preposition} ${took}` : "";
  return parts.join(", ") + time;
}

function workflowRun(payload, base) {
  const run = payload.workflow_run;
  if (payload.action !== "completed" || !object(run)) return null;
  if (run.status !== "completed") return null;
  if (!id(run.id) || !id(run.run_number) || !id(run.run_attempt)) return null;
  const path = typeof run.path === "string" ? run.path.split("@")[0] : "";
  const url = `${base}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
  const took = duration(run);
  const failed = FAILED.get(run.conclusion);
  const attempt = `${run.id}:${run.run_attempt}`;

  if (path === CI) {
    const place = where(run, payload.repository);
    if (!place) return null;
    const threadKey = `github:ci:${run.id}`;
    if (failed)
      return {
        key: `github:ci:${attempt}:${run.conclusion}`,
        text: `CI ${failed} ${place}: ${detail(run, took, "after")}`,
        url,
        threadKey,
      };
    // Only a passing rerun says anything: it may close a failure already
    // posted. A first attempt that passes is the normal case.
    if (run.conclusion === "success" && run.run_attempt > 1)
      return {
        key: `github:ci:${attempt}:recovered`,
        text: `CI recovered ${place}: ${detail(run, took, "in")}`,
        url,
        threadKey,
        recovery: true,
      };
    return null;
  }

  if (path === DEPLOY) {
    // The workflow skips every job off `main`, so a run elsewhere passes
    // having deployed nothing. Ignore cancellations, including superseded runs.
    if (run.head_branch !== "main") return null;
    if (run.event !== "push" && run.event !== "workflow_dispatch") return null;
    const threadKey = `github:deploy:${run.id}`;
    // A failed workflow may have stopped at its checks, before the deploy
    // job, so it says the workflow failed rather than that production did.
    if (failed)
      return {
        key: `github:deploy:${attempt}:${run.conclusion}`,
        text: `Deploy workflow ${failed} on main: ${detail(run, took, "after")}. Production may not have changed.`,
        url,
        threadKey,
      };
    // A workflow conclusion is not evidence of a particular step running.
    if (run.conclusion === "success")
      return {
        key: `github:deploy:${attempt}:success`,
        text: `Deploy workflow passed on main: ${detail(run, took, "in")}`,
        url,
        threadKey,
      };
  }
  return null;
}

function pullRequestEvent(payload, base) {
  const request = payload.pull_request;
  if (!object(request) || !id(request.number) || bot(request.user)) return null;
  if (payload.number !== undefined && payload.number !== request.number)
    return null;
  const url = `${base}/pull/${request.number}`;
  const threadKey = `github:pr:${request.number}`;
  if (payload.action === "opened")
    return {
      key: `github:pr:${request.number}:opened`,
      text:
        request.draft === true
          ? `Draft pull request #${request.number} opened`
          : `Pull request #${request.number} opened`,
      url,
      threadKey,
    };
  if (payload.action === "closed" && request.merged === true)
    return {
      key: `github:pr:${request.number}:merged`,
      text: `Pull request #${request.number} merged`,
      url,
      threadKey,
    };
  return null;
}

function review(payload, base) {
  const request = payload.pull_request;
  const submitted = payload.review;
  if (payload.action !== "submitted") return null;
  if (!object(request) || !id(request.number)) return null;
  if (!object(submitted) || !id(submitted.id) || bot(submitted.user))
    return null;
  const state = REVIEWS.get(submitted.state);
  if (!state) return null;
  return {
    key: `github:review:${submitted.id}`,
    text: `Pull request #${request.number}: ${state}`,
    url: `${base}/pull/${request.number}`,
    threadKey: `github:pr:${request.number}`,
  };
}

function release(payload, base) {
  const published = payload.release;
  if (payload.action !== "published" || !object(published)) return null;
  if (!id(published.id) || published.draft === true) return null;
  return {
    key: `github:release:${published.id}:published`,
    text:
      published.prerelease === true
        ? "Pre-release published"
        : "Release published",
    url: `${base}/releases`,
  };
}

function issue(payload, base) {
  const opened = payload.issue;
  if (payload.action !== "opened" || !object(opened)) return null;
  if (!id(opened.number) || opened.pull_request || bot(opened.user))
    return null;
  return {
    key: `github:issue:${opened.number}:opened`,
    text: `Issue #${opened.number} opened`,
    url: `${base}/issues/${opened.number}`,
  };
}

/** Keyed by the new total rather than by who starred, so no account
 * identifier is stored, and a star removed and given again says nothing. */
function star(payload, base) {
  const total = payload.repository.stargazers_count;
  if (payload.action !== "created" || !count(total) || total < 1) return null;
  return {
    key: `github:star:${total}`,
    text: `New star: ${total} in total`,
    url: `${base}/stargazers`,
  };
}

function fork(payload, base) {
  const forkee = payload.forkee;
  if (!object(forkee) || !id(forkee.id)) return null;
  return {
    key: `github:fork:${forkee.id}`,
    text: "Repository forked",
    url: `${base}/forks`,
  };
}

const handlers = new Map([
  ["workflow_run", workflowRun],
  ["pull_request", pullRequestEvent],
  ["pull_request_review", review],
  ["release", release],
  ["issues", issue],
  ["star", star],
  ["fork", fork],
]);

const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

/** The notification for one verified GitHub event, or null when it is for
 * another repository, malformed, or not worth a message.
 *
 * @param {string} event the `x-github-event` header, which only picks the
 *   handler; every handler checks the body has that event's shape
 * @param {unknown} payload the parsed body
 * @param {string} repository the configured `owner/repo`
 * @returns {{ key: string, text: string, url: string, threadKey?: string,
 *   recovery?: boolean } | null}
 */
export function notification(event, payload, repository) {
  if (
    typeof repository !== "string" ||
    !REPOSITORY.test(repository) ||
    repository.endsWith("/.") ||
    repository.endsWith("/..")
  )
    throw new TypeError("Expected the repository as owner/repo");
  const handler = handlers.get(event);
  if (!handler || !object(payload) || !object(payload.repository)) return null;
  const { full_name: name } = payload.repository;
  if (
    typeof name !== "string" ||
    name.toLowerCase() !== repository.toLowerCase()
  )
    return null;
  return handler(payload, `https://github.com/${repository}`);
}
