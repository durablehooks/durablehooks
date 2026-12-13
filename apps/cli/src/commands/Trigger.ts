/**
 * `dh trigger`: sends a test event from a source, signed by the service
 * with the source's own secret, so the whole path runs (verified,
 * delivered, the app's own check) with nothing set up at the provider
 * (docs/signatures.md). The events are `@durablehooks/fixtures`'; which
 * are offered, and what is said of what was received, is `Trigger.ts`'s.
 *
 * `--fault` makes one that fails its check on purpose. Sent to a local
 * handler, it passes only when the handler rejects it (`FaultOutcome.ts`).
 * `-d` replaces the
 * body and `-H` adds headers, as `dh send` takes them. Stdout is the
 * result, `--json` the API's answer; where it was sent goes to stderr.
 */
import { SourcesGroup } from "@durablehooks/api/Api";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { DateTime, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { SecureRandom } from "effect/crypto";
import * as DeliveryResult from "../DeliveryResult.ts";
import { bind, current } from "../DevelopmentProject.ts";
import * as Dev from "../Development.ts";
import { problem } from "../CommandResult.ts";
import * as Project from "../ProjectFixtures.ts";
import { answerAllowed, report, responseFlag } from "./Development.ts";
import * as Body from "../Body.ts";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  printJson,
  sessionEnded,
  show,
  dh,
} from "../Dh.ts";
import * as Send from "../Send.ts";
import * as Trigger from "../Trigger.ts";
import * as NextCommand from "../NextCommand.ts";

const { endpoints } = SourcesGroup;

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** A body as text, which a test event is sent as. */
const textOf = (bytes: Uint8Array) =>
  Effect.try({
    try: () => utf8.decode(bytes),
    catch: () =>
      new Send.SendUsage({
        message: "-d: a test event's body must be UTF-8 text.",
      }),
  });

export const trigger = Command.make(
  "trigger",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        "Source to send from; its secret signs the event",
      ),
      Argument.withSchema(SourceName),
      Argument.optional,
    ),
    event: Argument.String("event").pipe(
      Argument.withDescription(
        "Event name, such as invoice.paid (omit to list them, or send a sample)",
      ),
      // Checked in the handler, whose refusal does not repeat it: the
      // parser's would, line breaks and all.
      Argument.optional,
    ),
    dev: Flag.Boolean("dev").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Require a local dh dev target in this directory. Never call the API.",
      ),
    ),
    hosted: Flag.Boolean("hosted").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Use the configured API even when this directory has a dh dev session",
      ),
    ),
    wait: Flag.Boolean("wait").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Wait for the first delivery attempt at each destination",
      ),
    ),
    // Optional rather than defaulted, so `--repeat 1` is seen as asked:
    // browsing refuses it as it refuses every flag that sends.
    repeat: Flag.Int("repeat").pipe(
      Flag.withSchema(Project.Copies),
      Flag.withDescription("Send the same local delivery 1 to 20 times"),
      Flag.optional,
    ),
    seed: Flag.String("seed").pipe(
      Flag.withDescription("Reuse generated resource IDs in local fixtures"),
      Flag.optional,
    ),
    list: Flag.Boolean("list").pipe(
      Flag.withDescription(
        "List the source's events. With --as and no source, list the provider's offline",
      ),
      Flag.withDefault(false),
    ),
    as: Flag.String("as").pipe(
      Flag.withDescription(
        `Provider whose events to send (${Fixtures.providers.join(", ")})`,
      ),
      Flag.optional,
    ),
    fault: Flag.Literals("fault", Fault.literals).pipe(
      Flag.withDescription(
        "Make it fail its check on purpose. Locally, passes when the handler answers 400, 401 or 403",
      ),
      Flag.optional,
    ),
    data: Flag.String("data").pipe(
      Flag.withAlias("d"),
      Flag.withDescription(
        "Body instead of the event's: text, @file, or - for stdin",
      ),
      Flag.optional,
    ),
    header: Flag.String("header").pipe(
      Flag.withAlias("H"),
      Flag.withDescription('Extra header as "name: value", repeatable'),
      Flag.atLeast(0),
    ),
    response: responseFlag,
  },
  Effect.fn(function* ({
    source: given,
    event,
    list,
    as,
    fault,
    data,
    header,
    dev,
    hosted,
    wait,
    repeat: repeated,
    seed,
    response,
  }) {
    // A label is saved and printed: refused before anything is read.
    if (Option.isSome(event) && !Schema.is(Project.Event)(event.value))
      return yield* Project.badEvent();
    const added = yield* Effect.fromResult(Send.headers(header));
    const flags = yield* dh;
    const repeat = Option.getOrElse(repeated, () => 1);
    if ((flags.local && hosted) || (dev && (hosted || flags.local)))
      return yield* problem("Choose one of --dev, --local or --hosted.");
    // A provider and no source: its bundled events, read from this build
    // alone, before any project, session, credential or API is looked for.
    // Anything else is refused here, as offline, so `main.ts` can leave
    // out the update check for every call of this form (`Trigger.browsing`).
    if (Option.isSome(as) && Option.isNone(given)) {
      if (
        dev ||
        hosted ||
        Option.isSome(data) ||
        Option.isSome(fault) ||
        header.length > 0 ||
        wait ||
        response ||
        Option.isSome(repeated) ||
        Option.isSome(seed)
      )
        return yield* problem(
          `--as with no source lists a provider's bundled events offline, and takes only --list and --json. To send one, name the source: dh trigger --dev <source> <event> for a local handler, or dh trigger <source> <event> --as ${as.value} through the API.`,
        );
      // Refuses a provider with no events, naming those there are.
      yield* Effect.fromResult(
        Trigger.providerOf({ as, preset: Option.none() }),
      );
      const chosen = as.value;
      return flags.json
        ? yield* printJson(
            Schema.Array(Trigger.ListedEvent),
            Trigger.listed(chosen),
          )
        : yield* show(Schema.String, Trigger.browse(chosen), (text) => text);
    }
    const project =
      flags.local || hosted ? undefined : yield* dev ? Dev.required : current;
    if (response && !project)
      return yield* problem(
        "--response shows a local handler's answer. Use it with --dev, never with the API.",
      );
    if (response) yield* answerAllowed;
    // A project with local targets never falls back to the API: a source
    // without a target is refused, and the person chooses --hosted.
    if (project) {
      if (
        !dev &&
        (Option.isSome(flags.environment) || Option.isSome(flags.apiUrl))
      )
        return yield* problem(
          "This project has a local handler and an API target. Choose --dev for the handler or --hosted for the API.",
        );
      if (wait)
        return yield* problem(
          "Local tests already wait for the handler. Omit --wait.",
        );
      if (Option.isSome(as))
        return yield* problem(
          "Use dh dev --as to select the development signing scheme.",
        );
      if (list || (Option.isNone(event) && Option.isNone(data))) {
        const chosen = Option.isSome(given)
          ? given.value
          : (yield* bind(project)).session.source;
        const rows = yield* Project.list(chosen);
        return yield* show(
          Project.Listed,
          rows,
          (rs) =>
            rs.map((r) => r.event + "  " + r.description).join("\n") ||
            "Supply --data or create a project fixture.",
        );
      }
      const { session } = yield* bind(project, Option.getOrUndefined(given));
      const body = Option.isSome(data)
        ? yield* textOf(
            yield* Body.read(Send.bodySource(data.value), Effect.succeed("")),
          )
        : undefined;
      return yield* report(
        yield* Dev.sendShowing(
          {
            source: session.source,
            event: Option.getOrUndefined(event),
            headers: added,
            data: body,
            repeat,
            seed: Option.getOrUndefined(seed),
            fault: Option.getOrUndefined(fault),
          },
          project,
          response,
        ),
        session.to,
      );
    }
    if (repeat !== 1 || Option.isSome(seed))
      return yield* problem(
        "--repeat and --seed require a local dh dev session.",
      );
    if (Option.isNone(given))
      return yield* problem(
        `Specify a source, or start local simulation with dh dev --to localhost:3000/webhooks. To see a provider's events first: dh trigger --as github --list`,
      );
    const source = given.value;
    const environmentId = yield* environment;
    const api = yield* client;
    // The preset the source verifies as, if any: whose events it is
    // offered without `--as`.
    const preset = Option.isSome(as)
      ? Option.none<string>()
      : Option.flatMapNullishOr(
          Option.fromNullishOr(
            (yield* api.sources.list({
              params: { environmentId },
            })).sources.find((each) => each.name === source),
          ),
          (found) => found.verify?.preset?.name,
        );
    const provider = yield* Effect.fromResult(
      Trigger.providerOf({ as, preset }),
    );
    const chosen =
      Option.isSome(data) && Option.isNone(event) && !list
        ? { _tag: "Sample" as const }
        : yield* Effect.fromResult(
            Trigger.choose({ source, event, list, provider }),
          );
    if (chosen._tag === "List") {
      const root = yield* dh;
      if (root.json) {
        return yield* printJson(
          Schema.Array(Trigger.ListedEvent),
          Trigger.listed(chosen.provider),
        );
      }
      return yield* show(
        Schema.String,
        Trigger.list(
          chosen.provider,
          source,
          Option.isSome(as) ? "as" : "source",
          NextCommand.forEnvironment(environmentId, root).trigger ?? null,
        ),
        (text) => text,
      );
    }

    const built =
      chosen._tag === "Fixture"
        ? yield* Fixtures.build(chosen.fixture).pipe(
            Effect.provide(SecureRandom.layerWebCrypto),
          )
        : {
            headers: { "content-type": "application/json" },
            body: Send.sample(source, yield* DateTime.now),
          };
    const body = Option.isSome(data)
      ? yield* textOf(
          yield* Body.read(
            Send.bodySource(data.value),
            Effect.succeed(built.body),
          ),
        )
      : built.body;
    const received = yield* api.sources.test({
      params: { environmentId, source },
      payload: {
        body,
        headers: { ...built.headers, ...added },
        fault: Option.getOrUndefined(fault),
      },
    });
    yield* actedOnEnvironment(environmentId);
    if (wait && !received.held) {
      const results = yield* Effect.forEach(
        received.deliveries,
        (id) => DeliveryResult.wait(api, environmentId, received.id, id),
        { concurrency: 10 },
      );
      return yield* DeliveryResult.report(received.id, results);
    }
    yield* show(answerOf(endpoints.test), received, (shown) =>
      Trigger.received(shown, source),
    );
    if (Trigger.failed(received)) {
      process.exitCode = 1;
    }
  }, sessionEnded),
).pipe(
  Command.withShortDescription("Send a signed test event"),
  Command.withDescription(
    "Send a provider's test event from a source, signed with the source's secret. With no event, list the events, or send a sample if the source has none. Browse a provider's bundled events offline, with no sign-in or dh dev: dh trigger --as github --list",
  ),
);
