/**
 * `dh alerts`: who is told when one of the environment's destinations
 * starts failing (an issue opens) and when it is resolved. `get` says it;
 * `set` turns mail to the workspace's members on or off (`--mail on|off`)
 * and sets the webhook alerts are posted to (`--webhook-url`, whose
 * address is read from standard input or asked for without echo, never
 * given as a value); `remove-webhook` removes it; `test` sends a test
 * alert the way every alert is sent.
 *
 * The webhook's address is never printed: the API answers its host and
 * last four. With `--json`, stdout is the API's answer exactly; where a
 * change was made is said on stderr. What is printed is `AlertsFormat.ts`.
 */
import { AlertsGroup } from "@durablehooks/api/Api";
import { Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";
import {
  actedOnEnvironment,
  answerOf,
  client,
  dh,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as AlertsFormat from "../AlertsFormat.ts";
import * as SecretInput from "../SecretInput.ts";

const { endpoints } = AlertsGroup;

const get = Command.make(
  "get",
  {},
  Effect.fn(function* () {
    const environmentId = yield* environment;
    const api = yield* client;
    const view = yield* api.alerts.get({ params: { environmentId } });
    yield* show(answerOf(endpoints.get), view, AlertsFormat.lines);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Say who the environment's alerts go to: mail to the workspace's members, and the webhook by its host and last four",
  ),
);

const set = Command.make(
  "set",
  {
    mail: Flag.Literals("mail", ["on", "off"]).pipe(
      Flag.withDescription(
        "Mail the workspace's members when a destination starts failing and when it is resolved, or stop",
      ),
      Flag.optional,
    ),
    webhookUrl: Flag.Boolean("webhook-url").pipe(
      Flag.withDescription(
        "Set the webhook alerts are posted to (a Slack incoming webhook works as it is). Its URL is read from standard input, or asked for: never give it as a value",
      ),
      Flag.withDefault(false),
    ),
    fromEnv: Flag.String("from-env").pipe(
      Flag.withDescription(
        "With --webhook-url: the environment variable that holds its URL, as in CI",
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* (input) {
    const change = yield* Effect.fromResult(AlertsFormat.changeOf(input));
    const environmentId = yield* environment;
    const api = yield* client;
    const webhookUrl = change.webhook
      ? yield* SecretInput.read(
          AlertsFormat.webhookFrom(process.stdin.isTTY === true, input.fromEnv),
          {
            unset: AlertsFormat.unsetVariable,
            none: AlertsFormat.noWebhook,
          },
        )
      : undefined;
    const view = yield* api.alerts.set({
      params: { environmentId },
      payload: {
        ...(change.mail === undefined ? {} : { mail: change.mail }),
        ...(webhookUrl === undefined ? {} : { webhookUrl }),
      },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.set), view, AlertsFormat.lines);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Turn mail to the workspace's members on or off, and set the webhook alerts are posted to",
  ),
);

const removeWebhook = Command.make(
  "remove-webhook",
  {},
  Effect.fn(function* () {
    const environmentId = yield* environment;
    const api = yield* client;
    const view = yield* api.alerts.set({
      params: { environmentId },
      payload: { webhookUrl: null },
    });
    yield* actedOnEnvironment(environmentId);
    if ((yield* dh).json) {
      return yield* show(answerOf(endpoints.set), view, AlertsFormat.lines);
    }
    yield* Console.log(AlertsFormat.removedLine);
  }, sessionEnded),
).pipe(Command.withDescription("Remove the webhook alerts are posted to"));

const test = Command.make(
  "test",
  {},
  Effect.fn(function* () {
    const environmentId = yield* environment;
    const api = yield* client;
    const sent = yield* api.alerts.test({ params: { environmentId } });
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.test), sent, (answer) =>
      AlertsFormat.testLine(answer.channels),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Send a test alert to everyone who is told, the way every alert is sent",
  ),
);

export const alerts = Command.make("alerts").pipe(
  Command.withDescription(
    "Who is told when a destination starts failing, and when it is resolved",
  ),
  Command.withSubcommands([get, set, removeWebhook, test]),
);
