/** Set up a real provider test URL or prepare one customer's subscription
 * locally. Never replace routing or publish an event during setup. */
import { Recipient, Topic } from "@durablehooks/routing/domain/Names";
import { SubscriberUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import { problem } from "../CommandResult.ts";
import { dh, show } from "../Dh.ts";
import { initialize } from "../GuestInbox.ts";
import * as PrivateFile from "../PrivateFile.ts";

const file = "durablehooks.config.ts";

const cancelled = () => problem("Setup cancelled.");
const field = (
  given: Option.Option<string>,
  message: string,
  interactive: boolean,
) =>
  Option.isSome(given)
    ? Effect.succeed(given.value)
    : interactive
      ? Prompt.String({ message }).pipe(Effect.mapError(cancelled))
      : Effect.fail(
          problem(
            "Use dh init send --recipient <customer> --url <endpoint> --event <event>.",
          ),
        );

export const init = Command.make(
  "init",
  {
    mode: Argument.ChoiceWithValue("mode", [
      ["receive", "receive"],
      ["send", "send"],
    ]).pipe(Argument.optional),
    recipient: Flag.String("recipient").pipe(Flag.optional),
    url: Flag.String("url").pipe(Flag.optional),
    event: Flag.String("event").pipe(Flag.optional),
  },
  Effect.fn(function* ({ mode, recipient, url, event }) {
    const interactive = !!(
      process.stdin.isTTY &&
      process.stdout.isTTY &&
      !(yield* dh).json
    );
    const hasSubscriber = [recipient, url, event].some(Option.isSome);
    const direction = Option.isSome(mode)
      ? mode.value
      : hasSubscriber
        ? "send"
        : interactive
          ? yield* Prompt.Select({
              message: "What do you want to do?",
              choices: [
                {
                  title: "Receive webhooks",
                  description: "Get a test URL. No account needed.",
                  value: "receive",
                },
                {
                  title: "Send webhooks",
                  description:
                    "Choose a customer and an event to send from your app.",
                  value: "send",
                },
              ],
            }).pipe(Effect.mapError(cancelled))
          : "receive";
    if (direction === "receive") {
      if (hasSubscriber)
        return yield* problem("Subscriber flags are for dh init send.");
      return yield* initialize;
    }
    const customer = yield* Schema.decodeUnknownEffect(Recipient)(
      yield* field(recipient, "Customer ID", interactive),
    ).pipe(
      Effect.mapError(() =>
        problem("Use a lowercase customer ID, for example acme."),
      ),
    );
    const endpoint = yield* Schema.decodeUnknownEffect(SubscriberUrl)(
      yield* field(url, "Customer endpoint URL", interactive),
    ).pipe(
      Effect.mapError(() =>
        problem(
          "Use a public HTTPS endpoint without credentials, query or fragment.",
        ),
      ),
    );
    const topic = yield* Schema.decodeUnknownEffect(Topic)(
      yield* field(event, "Event type", interactive),
    ).pipe(
      Effect.mapError(() => problem("Use an event type such as invoice.paid.")),
    );
    const config = {
      destinations: {
        [customer + ".main"]: { url: endpoint, events: [topic] },
      },
      connections: [],
    };
    yield* Console.error("Writing " + file + " in " + process.cwd());
    yield* Effect.tryPromise({
      try: () =>
        PrivateFile.create(
          file,
          "export default " + JSON.stringify(config, null, 2) + ";\n",
        ),
      catch: (error) =>
        problem(
          PrivateFile.hasCode(error, "EEXIST")
            ? file +
                " already exists. Use dh subscribe to add an endpoint without replacing routing."
            : "Could not write " + file + ".",
        ),
    });
    yield* show(
      Schema.Struct({ file: Schema.String }),
      { file },
      (result) =>
        "Created " +
        result.file +
        ". Nothing has been sent.\nSign in and choose an empty environment before applying this file. dh apply replaces routing. Review with dh apply --preview.\nhttps://durablehooks.com/docs/sending",
    );
  }),
).pipe(
  Command.withShortDescription(
    "Receive webhooks without an account or set up customer delivery",
  ),
  Command.withDescription(
    "Choose receive to get a test URL or send to set up customer webhooks in a local config file. Without a terminal, defaults to receive.",
  ),
);
