/**
 * Turn one GitHub webhook into at most one Slack notification. Messages are
 * fixed text: titles, branch names, logins and bodies never reach Slack, so
 * nobody can post a mention or a link through a pull request. Links are built
 * from the configured repository and numeric IDs, never from payload URLs.
 * Keys come from the body's own identifiers, so a redelivery of the same
 * event, with a new delivery header, still maps to the key already sent.
 *
 * Each event's schema decodes only the fields a message is built from, so a
 * body without them says nothing. A field that only adds detail (a duration,
 * the pull request a run belongs to) is dropped when malformed rather than
 * silencing the whole message.
 */
import { DateTime, Duration, Effect, Option, Schema } from "effect";

/** The configured `owner/repo`: a GitHub login, then a repository name
 * that is not `.` or `..`. */
export const Repository = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/,
    {
      message: "Expected the repository as owner/repo",
    },
  ),
).pipe(Schema.brand("Repository"));
export type Repository = typeof Repository.Type;

/** One message for Slack. `threadKey` groups messages about the same run or
 * pull request; `recovery` marks one that may close a failure already
 * posted. */
export class Notification extends Schema.Class<Notification>("Notification")({
  key: Schema.String,
  text: Schema.String,
  url: Schema.String,
  threadKey: Schema.optionalKey(Schema.String),
  attempt: Schema.optionalKey(Schema.Int),
  recovery: Schema.optionalKey(Schema.Boolean),
}) {}

const CI = ".github/workflows/ci.yml";
const DEPLOY = ".github/workflows/deploy.yml";
const FAILED: ReadonlyMap<string, string> = new Map([
  ["failure", "failed"],
  ["timed_out", "timed out"],
  ["startup_failure", "could not start"],
]);
const REVIEWS = {
  approved: "approved",
  changes_requested: "changes requested",
} as const;
// Omit implausible durations for these two workflows.
const LONGEST_RUN = Duration.hours(72);

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

/** A field that only adds detail: absent when missing or malformed. */
const detail = <S extends Schema.Top>(schema: S) =>
  Schema.optional(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)));

/** Whoever acted, unless GitHub marks them as a bot. */
const isBot = Schema.is(Schema.Struct({ type: Schema.Literal("Bot") }));
const Person = Schema.optional(
  Schema.Unknown.check(
    Schema.makeFilter((user) => !isBot(user), { expected: "not a bot" }),
  ),
);

/** Enough of every body to tell which repository it is about. */
const Envelope = Schema.Struct({
  repository: Schema.Struct({ full_name: Schema.String }),
});

/** The single pull request a run belongs to. GitHub can list a fork's pull
 * requests that share a branch name, and lists none for a pull request from
 * a fork, so the base repository is checked before the number is used. */
const RunPullRequest = Schema.Tuple([
  Schema.Struct({
    number: PositiveInt,
    base: Schema.Struct({ repo: Schema.Struct({ id: PositiveInt }) }),
  }),
]);

const WorkflowRun = Schema.Struct({
  action: Schema.Literal("completed"),
  repository: Schema.Struct({ id: detail(PositiveInt) }),
  workflow_run: Schema.Struct({
    id: PositiveInt,
    run_number: PositiveInt,
    run_attempt: PositiveInt,
    path: Schema.String,
    status: Schema.Literal("completed"),
    conclusion: Schema.Literals([
      "success",
      "failure",
      "timed_out",
      "startup_failure",
    ]),
    event: Schema.Literals([
      "pull_request",
      "merge_group",
      "workflow_dispatch",
      "push",
    ]),
    head_branch: Schema.optional(Schema.Unknown),
    run_started_at: detail(Schema.DateTimeUtcFromString),
    updated_at: detail(Schema.DateTimeUtcFromString),
    pull_requests: detail(RunPullRequest),
  }),
});
type Run = (typeof WorkflowRun.Type)["workflow_run"];

const PullRequest = Schema.Struct({
  action: Schema.Literals(["opened", "closed"]),
  number: Schema.optional(PositiveInt),
  pull_request: Schema.Struct({
    number: PositiveInt,
    user: Person,
    draft: detail(Schema.Boolean),
    merged: detail(Schema.Boolean),
  }),
});

const Review = Schema.Struct({
  action: Schema.Literal("submitted"),
  pull_request: Schema.Struct({ number: PositiveInt }),
  review: Schema.Struct({
    id: PositiveInt,
    user: Person,
    state: Schema.Literals(["approved", "changes_requested"]),
  }),
});

const Release = Schema.Struct({
  action: Schema.Literal("published"),
  release: Schema.Struct({
    id: PositiveInt,
    draft: detail(Schema.Boolean),
    prerelease: detail(Schema.Boolean),
  }),
});

const Issue = Schema.Struct({
  action: Schema.Literal("opened"),
  issue: Schema.Struct({
    number: PositiveInt,
    pull_request: Schema.optional(Schema.Unknown),
    user: Person,
  }),
});

const Star = Schema.Struct({
  action: Schema.Literal("created"),
  repository: Schema.Struct({ stargazers_count: PositiveInt }),
});

const Fork = Schema.Struct({ forkee: Schema.Struct({ id: PositiveInt }) });

function duration(run: Run): string | undefined {
  if (run.run_started_at === undefined || run.updated_at === undefined)
    return undefined;
  const elapsed = DateTime.distance(run.run_started_at, run.updated_at);
  if (
    Duration.isNegative(elapsed) ||
    Duration.isGreaterThan(elapsed, LONGEST_RUN)
  )
    return undefined;
  const seconds = Math.round(Duration.toSeconds(elapsed));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${rest}s`;
  return `${rest}s`;
}

function where(run: Run, repositoryId: number | undefined): string {
  switch (run.event) {
    case "pull_request": {
      const request = run.pull_requests?.[0];
      return request !== undefined &&
        repositoryId !== undefined &&
        request.base.repo.id === repositoryId
        ? `on pull request #${request.number}`
        : "on a pull request";
    }
    case "merge_group":
      return "in the merge queue";
    case "workflow_dispatch":
      return "on a manual run";
    case "push":
      return "on a push";
  }
}

function summary(run: Run, took: string | undefined, preposition: string) {
  const parts = [`run #${run.run_number}`];
  if (run.run_attempt > 1) parts.push(`attempt ${run.run_attempt}`);
  const time = took ? ` ${preposition} ${took}` : "";
  return parts.join(", ") + time;
}

function workflowRun(
  { repository, workflow_run: run }: typeof WorkflowRun.Type,
  base: string,
): Option.Option<Notification> {
  const path = run.path.split("@")[0];
  const url = `${base}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
  const took = duration(run);
  const failed = FAILED.get(run.conclusion);
  const attempt = `${run.id}:${run.run_attempt}`;

  if (path === CI) {
    const place = where(run, repository.id);
    const threadKey = `github:ci:${run.id}`;
    if (failed)
      return Option.some(
        new Notification({
          key: `github:ci:${attempt}:${run.conclusion}`,
          text: `CI ${failed} ${place}: ${summary(run, took, "after")}`,
          url,
          threadKey,
          attempt: run.run_attempt,
        }),
      );
    // Only a passing rerun says anything: it may close a failure already
    // posted. A first attempt that passes is the normal case.
    if (run.conclusion === "success" && run.run_attempt > 1)
      return Option.some(
        new Notification({
          key: `github:ci:${attempt}:recovered`,
          text: `CI recovered ${place}: ${summary(run, took, "in")}`,
          url,
          threadKey,
          attempt: run.run_attempt,
          recovery: true,
        }),
      );
    return Option.none();
  }

  if (path === DEPLOY) {
    // The workflow skips every job off `main`, so a run elsewhere passes
    // having deployed nothing. Ignore cancellations, including superseded runs.
    if (run.head_branch !== "main") return Option.none();
    if (run.event !== "push" && run.event !== "workflow_dispatch")
      return Option.none();
    const threadKey = `github:deploy:${run.id}`;
    // A failed workflow may have stopped at its checks, before the deploy
    // job, so it says the workflow failed rather than that production did.
    if (failed)
      return Option.some(
        new Notification({
          key: `github:deploy:${attempt}:${run.conclusion}`,
          text: `Deploy workflow ${failed} on main: ${summary(run, took, "after")}. Production may not have changed.`,
          url,
          threadKey,
        }),
      );
    // A workflow conclusion is not evidence of a particular step running.
    return Option.some(
      new Notification({
        key: `github:deploy:${attempt}:success`,
        text: `Deploy workflow passed on main: ${summary(run, took, "in")}`,
        url,
        threadKey,
      }),
    );
  }
  return Option.none();
}

function pullRequest(
  { action, number, pull_request: request }: typeof PullRequest.Type,
  base: string,
): Option.Option<Notification> {
  if (number !== undefined && number !== request.number) return Option.none();
  const url = `${base}/pull/${request.number}`;
  const threadKey = `github:pr:${request.number}`;
  if (action === "opened")
    return Option.some(
      new Notification({
        key: `github:pr:${request.number}:opened`,
        text:
          request.draft === true
            ? `Draft pull request #${request.number} opened`
            : `Pull request #${request.number} opened`,
        url,
        threadKey,
      }),
    );
  if (request.merged === true)
    return Option.some(
      new Notification({
        key: `github:pr:${request.number}:merged`,
        text: `Pull request #${request.number} merged`,
        url,
        threadKey,
      }),
    );
  return Option.none();
}

function review(
  { pull_request: request, review: submitted }: typeof Review.Type,
  base: string,
): Option.Option<Notification> {
  return Option.some(
    new Notification({
      key: `github:review:${submitted.id}`,
      text: `Pull request #${request.number}: ${REVIEWS[submitted.state]}`,
      url: `${base}/pull/${request.number}`,
      threadKey: `github:pr:${request.number}`,
    }),
  );
}

function release(
  { release: published }: typeof Release.Type,
  base: string,
): Option.Option<Notification> {
  if (published.draft === true) return Option.none();
  return Option.some(
    new Notification({
      key: `github:release:${published.id}:published`,
      text:
        published.prerelease === true
          ? "Pre-release published"
          : "Release published",
      url: `${base}/releases`,
    }),
  );
}

function issue(
  { issue: opened }: typeof Issue.Type,
  base: string,
): Option.Option<Notification> {
  // GitHub sends pull requests as issues too, marked by this field.
  if (opened.pull_request) return Option.none();
  return Option.some(
    new Notification({
      key: `github:issue:${opened.number}:opened`,
      text: `Issue #${opened.number} opened`,
      url: `${base}/issues/${opened.number}`,
    }),
  );
}

/** Keyed by the new total rather than by who starred, so no account
 * identifier is stored, and a star removed and given again says nothing. */
function star(
  { repository }: typeof Star.Type,
  base: string,
): Option.Option<Notification> {
  const total = repository.stargazers_count;
  return Option.some(
    new Notification({
      key: `github:star:${total}`,
      text: `New star: ${total} in total`,
      url: `${base}/stargazers`,
    }),
  );
}

function fork(
  { forkee }: typeof Fork.Type,
  base: string,
): Option.Option<Notification> {
  return Option.some(
    new Notification({
      key: `github:fork:${forkee.id}`,
      text: "Repository forked",
      url: `${base}/forks`,
    }),
  );
}

type Handler = (payload: unknown, base: string) => Option.Option<Notification>;

/** A handler that words the body once it has its event's shape. */
const on = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  word: (event: S["Type"], base: string) => Option.Option<Notification>,
): Handler => {
  const decode = Schema.decodeUnknownOption(schema);
  return (payload, base) =>
    Option.flatMap(decode(payload), (event) => word(event, base));
};

const handlers: ReadonlyMap<string, Handler> = new Map([
  ["workflow_run", on(WorkflowRun, workflowRun)],
  ["pull_request", on(PullRequest, pullRequest)],
  ["pull_request_review", on(Review, review)],
  ["release", on(Release, release)],
  ["issues", on(Issue, issue)],
  ["star", on(Star, star)],
  ["fork", on(Fork, fork)],
]);

const decodeEnvelope = Schema.decodeUnknownOption(Envelope);

/**
 * The notification for one verified GitHub event, or none when it is for
 * another repository, malformed, or not worth a message.
 *
 * @param event the `x-github-event` header, which only picks the handler;
 *   every handler checks the body has that event's shape
 * @param payload the parsed body
 * @param repository the configured `owner/repo`
 */
export function notification(
  event: string,
  payload: unknown,
  repository: Repository,
): Option.Option<Notification> {
  const handler = handlers.get(event);
  if (handler === undefined) return Option.none();
  return decodeEnvelope(payload).pipe(
    Option.filter(
      ({ repository: { full_name } }) =>
        full_name.toLowerCase() === repository.toLowerCase(),
    ),
    Option.flatMap(() => handler(payload, `https://github.com/${repository}`)),
  );
}
