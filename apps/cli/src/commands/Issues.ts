/**
 * `dh issues`: a destination's failures of one kind, grouped for as long as
 * they last. `list` pages through them, the newest opened first, narrowed
 * to a state; `get` shows one; `ack` acknowledges one (it stays grouped,
 * and is still resolved by the next delivery that succeeds); `resolve`
 * closes one by hand, for good.
 */
import { IssuesGroup } from "@durablehooks/api/Api";
import { IssueFilter } from "@durablehooks/delivery/application/IssuePage";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as IssueFormat from "../IssueFormat.ts";
import * as Paging from "../Paging.ts";

const { endpoints } = IssuesGroup;

const issueArgument = Argument.String("issue-id").pipe(
  Argument.withDescription("The issue, such as iss_01..."),
  Argument.withSchema(IssueId),
);

const list = Command.make(
  "list",
  {
    limit: Paging.limit,
    before: Paging.before("issues", IssueId),
    state: Flag.Literals("state", IssueFilter.literals).pipe(
      Flag.withDescription(
        "Show only issues in this state; live is open and acknowledged",
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ limit, before, state }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const page = yield* api.issues.list({
      params: { environmentId },
      query: {
        limit,
        before: Option.getOrUndefined(before),
        state: Option.getOrUndefined(state),
      },
    });
    yield* show(answerOf(endpoints.list), page, (shown) =>
      Paging.lines(
        shown,
        IssueFormat.summaryLine,
        Option.isSome(state) ? `No ${state.value} issues.` : "No issues yet.",
      ),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription("List issues, the newest opened first"),
  Command.withAlias("ls"),
);

const get = Command.make(
  "get",
  { id: issueArgument },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const issue = yield* api.issues.get({
      params: { environmentId, issueId: id },
    });
    yield* show(answerOf(endpoints.get), issue, IssueFormat.detail);
  }, sessionEnded),
).pipe(Command.withDescription("Show one issue"));

const ack = Command.make(
  "ack",
  { id: issueArgument },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const issue = yield* api.issues.acknowledge({
      params: { environmentId, issueId: id },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(
      answerOf(endpoints.acknowledge),
      issue,
      IssueFormat.summaryLine,
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Acknowledge an issue: it stays grouped, and is still resolved by the next delivery that succeeds",
  ),
);

const resolve = Command.make(
  "resolve",
  { id: issueArgument },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const issue = yield* api.issues.resolve({
      params: { environmentId, issueId: id },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.resolve), issue, IssueFormat.summaryLine);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Resolve an issue by hand, for good: the next failure of its kind opens a new one",
  ),
);

export const issues = Command.make("issues").pipe(
  Command.withDescription(
    "A destination's failures of one kind, grouped for as long as they last",
  ),
  Command.withSubcommands([list, get, ack, resolve]),
);
