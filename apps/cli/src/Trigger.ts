/**
 * The parts of `dh trigger` decided without sending anything: whose test
 * events a source is offered, which one an event's name means, how they
 * are listed, and what is said of what was received. The command is in
 * `commands/Trigger.ts`; the events themselves are `@durablehooks/
 * fixtures`.
 *
 * A source that verifies as a preset is offered that provider's events.
 * Any other (one that does not verify, or verifies by a pattern written
 * out, or as a preset with no events yet) is offered none, unless
 * `--as <provider>` chooses whose to send; with neither, `dh trigger`
 * sends the small sample `dh send` sends. With no event named, or with
 * `--list`, it lists the provider's events.
 *
 * `--as <provider>` with no source browses that provider's bundled events
 * and nothing else: no project, session, credentials, API or network are
 * read, so a person can see what ships before signing in or choosing a
 * handler. Asked with a flag that sends or picks a target, it refuses,
 * still offline (`browsing`, which `main.ts` also asks, to leave out the
 * update check).
 *
 * Through the API only bundled events are sent. An event of the person's
 * own goes to a local handler (`ProjectFixtures.example`).
 *
 * What was received is said as `dh send` says it (`Send.accepted`,
 * `VerdictFormat.reasonBlock`), so the two say the same things, with a
 * `Fault` row saying whether the fault asked for had its effect. A test
 * event held when no fault was asked for is a failure (exit 1), as a held
 * `dh send` is; one held by the fault that was asked for is what was
 * asked, and is not.
 */
import type { TestEventReceived } from "@durablehooks/api/TestEvents";
import type { Fixture } from "@durablehooks/fixtures/Fixture";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { Option, Result, Schema } from "effect";
import * as Send from "./Send.ts";
import * as VerdictFormat from "./VerdictFormat.ts";

/** A call of `dh trigger` that names something there is not. */
export class TriggerUsage extends Schema.TaggedError<TriggerUsage>()(
  "TriggerUsage",
  { message: Schema.String },
) {}

/** What `dh trigger` is to do. */
export type TriggerChoice =
  | { readonly _tag: "List"; readonly provider: string }
  | { readonly _tag: "Fixture"; readonly fixture: Fixture }
  | { readonly _tag: "Sample" };

const providerList = Fixtures.providers.join(", ");

/**
 * Whose events a source is offered: `--as`, else the preset it verifies
 * as, if that preset has events.
 */
export const providerOf = (input: {
  readonly as: Option.Option<string>;
  readonly preset: Option.Option<string>;
}): Result.Result<Option.Option<string>, TriggerUsage> => {
  if (Option.isSome(input.as)) {
    return Fixtures.forProvider(input.as.value).length > 0
      ? Result.succeed(input.as)
      : Result.fail(
          new TriggerUsage({
            message: `No test events for ${input.as.value}. --as takes: ${providerList}.`,
          }),
        );
  }
  return Result.succeed(
    Option.filter(
      input.preset,
      (preset) => Fixtures.forProvider(preset).length > 0,
    ),
  );
};

/** Which of its forms a call of `dh trigger` names. */
export const choose = (input: {
  readonly source: string;
  readonly event: Option.Option<string>;
  readonly list: boolean;
  readonly provider: Option.Option<string>;
}): Result.Result<TriggerChoice, TriggerUsage> => {
  const { source } = input;
  if (Option.isNone(input.provider)) {
    if (input.list || Option.isSome(input.event)) {
      return Result.fail(
        new TriggerUsage({
          message: `${source} has no test events of its own. Pick a provider with --as (${providerList}), or send a sample: dh trigger ${source}`,
        }),
      );
    }
    return Result.succeed({ _tag: "Sample" });
  }
  const provider = input.provider.value;
  if (input.list || Option.isNone(input.event)) {
    return Result.succeed({ _tag: "List", provider });
  }
  const event = input.event.value;
  return Option.match(Fixtures.find(provider, event), {
    onSome: (fixture) => Result.succeed({ _tag: "Fixture", fixture }),
    onNone: () =>
      Result.fail(
        new TriggerUsage({
          message: `No ${provider} event ${event}. Events: ${Fixtures.forProvider(
            provider,
          )
            .map((fixture) => fixture.event)
            .join(
              ", ",
            )}. Another event is sent to a local handler: dh trigger --dev ${source} ${event} -d @event.json`,
        }),
      ),
  });
};

/**
 * A provider's events, one per line, each with what it is, and the command
 * that sends one: with `--as` where that is what chose the provider, since
 * without it a source that does not verify has none.
 */
export const list = (
  provider: string,
  source: string,
  chosenBy: "as" | "source" = "source",
  target: string | null = "",
): string =>
  [
    ...table(provider),
    "",
    target === null
      ? "Use the same API and environment to send a test event."
      : `Send one: dh trigger ${source} <event>${chosenBy === "as" ? ` --as ${provider}` : ""}${target ? " " + target : ""}`,
  ].join("\n");

/** A provider's events, one per line, each with what it is. */
const table = (provider: string): ReadonlyArray<string> => {
  const fixtures = Fixtures.forProvider(provider);
  const width = Math.max(...fixtures.map((fixture) => fixture.event.length));
  return fixtures.map(
    (fixture) => `${fixture.event.padEnd(width)}  ${fixture.description}`,
  );
};

/**
 * A provider's events browsed offline (`dh trigger --as <provider>`), each
 * with what it is, then how to send one: locally with no account, or from
 * a source of the person's own.
 */
export const browse = (provider: string): string =>
  [
    ...table(provider),
    "",
    `Locally: dh dev ${provider} --to localhost:3000/webhooks, then dh trigger --dev ${provider} <event>`,
    `From a source: dh trigger <source> <event> --as ${provider}`,
  ].join("\n");

/** The options `dh trigger` and `dh` take a value after. */
const valueFlags = new Set([
  "--as",
  "--data",
  "-d",
  "--header",
  "-H",
  "--fault",
  "--repeat",
  "--seed",
  "--api-url",
  "--environment",
  "-e",
  "--api-key",
]);
/** Its booleans, each of which may be followed by a literal value. */
const booleanFlags = new Set([
  "--list",
  "--json",
  "--local",
  "--dev",
  "--hosted",
  "--wait",
  "--response",
]);
const booleanValues = new Set([
  "true",
  "yes",
  "on",
  "1",
  "y",
  "false",
  "no",
  "off",
  "0",
  "n",
]);

/**
 * Whether the words after `dh trigger` name a provider with `--as` and no
 * source. The command then lists that provider's bundled events, or
 * refuses whatever else was asked with them, offline either way, before
 * any project, credential or API is read (`commands/Trigger.ts`). `main.ts`
 * asks before the command is parsed (`Demo.commandAt` finds `trigger`),
 * so such a call neither reads the config directory nor asks npm for an
 * update.
 *
 * A word it cannot place is taken as the source, so an unfamiliar spelling
 * only ever keeps the update check, never leaves it out of a call that
 * reaches the API.
 */
export const browsing = (rest: ReadonlyArray<string>): boolean => {
  let as = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--") return false;
    const [name = ""] = arg.split("=", 1);
    if (name === "--as") as = true;
    if (valueFlags.has(arg)) i++;
    else if (booleanFlags.has(arg) && booleanValues.has(rest[i + 1] ?? "")) i++;
    else if (!arg.startsWith("-")) return false;
  }
  return as;
};

/** A provider's events as `--json` prints them. */
export const ListedEvent = Schema.Struct({
  provider: Schema.String,
  event: Schema.String,
  description: Schema.String,
});

export const listed = (provider: string) =>
  Fixtures.forProvider(provider).map((fixture) => ({
    provider: fixture.provider,
    event: fixture.event,
    description: fixture.description,
  }));

/**
 * Whether a result is a failure: held when no fault was asked for. A
 * fault that holds it is what was asked for.
 */
export const failed = (received: TestEventReceived): boolean =>
  received.held && received.fault === null;

/** The `Fault` row: the fault asked for, and whether it had its effect. */
const faultRow = (fault: string, effect: string): string =>
  VerdictFormat.row("Fault", `${fault} (${effect})`);

/** What a person is told of a test event received. */
export const received = (
  received: TestEventReceived,
  source: string,
): string => {
  const { verification, fault } = received;
  if (received.held) {
    return [
      VerdictFormat.row("Received", `${received.id}  held`),
      ...(verification === null ? [] : VerdictFormat.reasonBlock(verification)),
      fault === null
        ? VerdictFormat.checkAgainHint(received.id)
        : faultRow(fault, "as asked"),
    ].join("\n");
  }
  return [
    Send.accepted(
      { id: received.id, deliveries: received.deliveries },
      source,
      verification,
    ),
    ...(fault === null
      ? []
      : verification === null
        ? [faultRow(fault, `no effect: ${source} does not verify`)]
        : verification.status === "verified"
          ? [
              faultRow(
                fault,
                `no effect: ${verification.scheme} does not check it`,
              ),
            ]
          : [faultRow(fault, "as asked")]),
  ].join("\n");
};
