/**
 * `dh inbox`: the URL to capture webhooks with in the environment, as the
 * dashboard's Webhooks screen offers it. It reads and writes nothing else:
 * the source is chosen from routing (`CaptureSource.suggest` in the routing
 * context, which the dashboard uses too), so the two always agree, and a
 * webhook sent there is stored and shown, never forwarded or verified,
 * until someone connects the source.
 *
 * Stdout is the URL alone, so `curl "$(dh inbox)"` works; a line on stderr
 * says it captures only and where forwarding is explained. With `--json`,
 * the URL, the source, the environment and the routing version it was
 * chosen from.
 *
 * The hint names no command to run. A ready `dh connect` line would carry
 * none of the target this one was given (`--local`, `-e`, an API from the
 * environment), so pasted as it is it could change another environment's
 * routing; it would also need a handler and a check only the person knows.
 * `dh connect --help` asks for nothing and changes nothing.
 *
 * Nothing is printed when the API cannot say where ingest is served, or
 * the environment's address or routing cannot be read: a URL missing its
 * host, or naming a source routing has since given a handler, would be
 * worse than the error.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as CaptureSource from "@durablehooks/routing/domain/CaptureSource";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Console, Effect, Schema } from "effect";
import { problem } from "../CommandResult.ts";
import { inspect, keep, pair } from "../GuestInbox.ts";
import { Command, Flag } from "effect/cli";
import {
  client,
  dh,
  environmentOf,
  sessionEnded,
  show,
  target,
} from "../Dh.ts";
import * as Ingest from "../Ingest.ts";

/** What `--json` prints. */
export const Inbox = Schema.Struct({
  url: Schema.String,
  source: SourceName,
  environmentId: EnvironmentId,
  /** The routing version the source was chosen from. */
  routingVersion: Schema.Int,
  /** Always `"capture"`: stored and shown, not forwarded or verified. */
  mode: Schema.Literal("capture"),
});
export type Inbox = typeof Inbox.Type;

/** The line on stderr beside the URL. */
export const note =
  "Capture only: not forwarded or verified. To forward it, see dh connect --help";

export const inbox = Command.make(
  "inbox",
  {
    handoff: Flag.Boolean("pair").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Open your temporary inbox in the dashboard with a one-time code",
      ),
    ),
    keepUrl: Flag.Boolean("keep").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Keep future traffic from your temporary URL in the named environment after login",
      ),
    ),
    guest: Flag.Boolean("guest").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Inspect the temporary inbox created by dh init receive",
      ),
    ),
  },
  Effect.fn(function* ({ guest, keepUrl, handoff }) {
    if (handoff)
      return guest || keepUrl
        ? yield* problem("Run --pair on its own.")
        : yield* pair();
    if (keepUrl) return yield* keep(guest);
    if (guest) return yield* inspect;
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const api = yield* client;
    const [origin, address, applied] = yield* Effect.all(
      [
        Ingest.originOf(api),
        Ingest.addressOf(api, environmentId, where.api.local),
        api.routing.get({ params: { environmentId } }),
      ],
      { concurrency: "unbounded" },
    );
    const source = CaptureSource.suggest(applied.definition);
    const result: Inbox = {
      url: CaptureSource.urlOf(`${origin}/in/${address}`, source),
      source,
      environmentId,
      routingVersion: applied.version,
      mode: "capture",
    };
    yield* show(Inbox, result, ({ url }) => url);
    if (!(yield* dh).json) {
      yield* Console.error(note);
    }
  }, sessionEnded),
).pipe(
  Command.withShortDescription("Show the capture URL"),
  Command.withDescription(
    "Show a URL that captures webhooks without forwarding or verifying them",
  ),
);
