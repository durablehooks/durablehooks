/**
 * **Copy for agent**, on a request's timeline: what a person pastes into a
 * coding agent about this one request. Three cases, each its own text:
 *
 * - a delivery failed: steps that end with the person's handler fixed, in
 *   the order an agent can take them safely. Read the summary, which holds
 *   no payload; ask before reading an attempt's response or saving the
 *   body; put synthetic values where the mask left placeholders, so the
 *   fixture takes the failure's branch; reproduce with it against a local
 *   handler (`dh dev`, `dh trigger --dev`), which never reaches a real
 *   destination, signed as the handler checks (`--as`: a source's name,
 *   such as `billing`, does not say its provider), and see the same
 *   failure before fixing it; ask before replaying, and read the summary
 *   again after. Nothing in it permits a send to a real destination.
 * - held: nothing was delivered, so there is nothing to replay. The
 *   secret is the person's to put right; the agent asks before checking
 *   it again, since a check that passes delivers it.
 * - anything else: the states and the read-only summary, and no steps.
 *
 * A prompt is pasted into tools that keep it, so it holds only what this
 * service makes: identifiers that pass their Schema, states and outcomes
 * from closed sets, counts and status codes. Never a source's or a
 * destination's name, a URL, a path, an event name, a header or a body:
 * those are the sender's or the person's text. Where a command needs one
 * of them, it says `<source>`, and says where the agent finds it.
 *
 * Commands act on the environment shown (`SignatureCommands.targetFlags`):
 * `--local` on a stack with sign-in off, `-e` signed in. `dh dev` and
 * `dh trigger --dev` take neither: they never call an API.
 */
import type { Timeline } from "@durablehooks/api/Timeline";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type {
  AttemptStep,
  Lane,
} from "@durablehooks/delivery/domain/RequestTimeline";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Schema } from "effect";
import * as SignatureCommands from "./SignatureCommands.ts";

export interface Input {
  readonly timeline: Pick<Timeline, "request" | "lanes">;
  readonly target: SignatureCommands.Target;
}

type Attempt = typeof AttemptStep.Type;

const isRequestId = Schema.is(RequestId);
const isDeliveryId = Schema.is(DeliveryId);
const isAttemptId = Schema.is(AttemptId);

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const lastAttempt = (lane: Lane): Attempt | undefined =>
  lane.steps.filter((step): step is Attempt => step._tag === "Attempt").at(-1);

/** How the last attempt went, in words from closed sets and a status. */
const outcomeOf = (attempt: Attempt): string => {
  switch (attempt.outcome) {
    case "Responded":
      return `answered ${attempt.status ?? "?"}`;
    case "TimedOut":
      return "timed out";
    case "Unreachable":
      return "unreachable";
  }
};

const laneLine = (lane: Lane): string => {
  const last = lastAttempt(lane);
  return (
    `- ${lane.deliveryId} ${lane.status} after ${plural(lane.attempts, "attempt")}` +
    (last === undefined ? "" : `, last ${outcomeOf(last)}`)
  );
};

const verificationWord = (request: Input["timeline"]["request"]): string =>
  request.verification === null ? "not verified" : request.verification.status;

/**
 * The prompt, whole. A request or a delivery whose identifier does not
 * pass its Schema is left out rather than written into a command.
 */
export const build = ({ timeline, target }: Input): string => {
  const { request } = timeline;
  const requestId = request.id;
  if (!isRequestId(requestId)) {
    return "";
  }
  const flags = SignatureCommands.targetFlags(target);
  const lanes = timeline.lanes.filter((lane) => isDeliveryId(lane.deliveryId));
  const summary = `dh timeline ${requestId} --summary --json${flags}`;
  const scope = target.signIn
    ? "Commands act on the hosted environment named by -e. If dh asks you to sign in, ask the developer to run dh login."
    : "Commands act on the local stack (--local).";

  if (request.held) {
    return [
      `Durablehooks request ${requestId} was held: its signature check failed, so nothing was delivered. Do not replay it.`,
      scope,
      "",
      "1. Read the safe summary (IDs and states, no payload):",
      `   ${summary}`,
      "2. Ask the developer to put the right signing secret in place. Never ask for the secret, print it or write it anywhere.",
      target.signIn
        ? "3. Then ask the developer before checking it again: if it passes, it is delivered to the real destination. Never run this without their yes."
        : "3. Then ask the developer before checking it again: if it passes, it is delivered to the destination. Never run this without their yes.",
      `   ${SignatureCommands.verifyRequest(target, requestId)}`,
    ].join("\n");
  }

  const failed = lanes.filter((lane) => lane.status === "failed");
  const facts = [
    `Durablehooks request ${requestId}: ${verificationWord(request)}.`,
    ...(lanes.length === 0 ? ["No deliveries."] : lanes.map(laneLine)),
  ];

  if (failed.length === 0) {
    const pending = lanes.some((lane) => lane.status === "pending");
    return [
      ...facts,
      "",
      pending
        ? "No delivery has failed; retries are still due. Do not replay."
        : "Nothing failed. Do not replay.",
      "Read-only summary:",
      summary,
    ].join("\n");
  }

  // Only a response is worth reading whole: a timeout or an unreachable
  // handler left none.
  const answered = failed.flatMap((lane) => {
    const last = lastAttempt(lane);
    return last?.outcome === "Responded" && isAttemptId(last.attemptId)
      ? [`   dh attempt ${lane.deliveryId} ${last.attemptId}${flags}`]
      : [];
  });
  const outcomes = new Set(
    failed.map((lane) => lastAttempt(lane)?.outcome).filter(Boolean),
  );
  const hints = [
    outcomes.has("TimedOut") &&
      "   A timeout: answer 2xx sooner and queue slow work.",
    outcomes.has("Unreachable") &&
      "   Unreachable: check the handler is running and reachable.",
  ].filter((hint): hint is string => typeof hint === "string");
  const steps: Array<ReadonlyArray<string>> = [
    [
      "Read the safe summary (IDs, states and status codes, no payload):",
      `   ${summary}`,
      ...hints,
    ],
    answered.length === 0
      ? []
      : [
          "Ask the developer before reading the last attempt in full: its response headers and body can hold private data.",
          ...answered,
        ],
    [
      "Ask the developer before saving the request's body as a fixture, in the handler's project. Strings become [redacted] and numbers 0, and headers are left out, but keys, booleans and structure stay. Never unmask it.",
      `   dh fixtures capture ${requestId} --name ${requestId}${flags}`,
    ],
    [
      "Replace the placeholders the handler reads with synthetic values that take the failure's branch: the event type and any number it checks. Ask the developer which event it was, or read the handler's branches; never copy values from the live request.",
    ],
    [
      "If the handler runs on this machine, reproduce it there. <source> is the folder the fixture was saved in; its name does not say which provider sent it. <preset> is the signature the handler checks: the provider's own preset (dh dev --help lists them) if it verifies the provider's header, or standard-webhooks if it verifies the destination signature; drop --as if it checks none. Load only the development key dh dev prints, and never weaken the handler's check to pass.",
      "   dh dev <source> --as <preset> --to localhost:<port>/<path>",
      `   dh trigger --dev <source> ${requestId}`,
    ],
    [
      "It must fail as the hosted delivery did, through the same code path, before you change anything. Then fix the handler until the same command answers 2xx.",
    ],
    [
      target.signIn
        ? "Ask the developer before any hosted replay: it sends to the real destination again. Never replay without their yes."
        : "Ask the developer before replaying: it sends to the destination again. Never replay without their yes.",
      ...failed.map(
        (lane) => `   dh deliveries replay ${lane.deliveryId}${flags}`,
      ),
      "   Then read the summary again: the delivery must say delivered, and its new attempt 2xx.",
    ],
  ];
  return [
    ...facts,
    "",
    "Help fix the handler behind the failed delivery. Stop at each step that says to ask.",
    scope,
    "",
    ...steps
      .filter((step) => step.length > 0)
      .flatMap(([first, ...rest], index) => [
        `${index + 1}. ${first}`,
        ...rest,
      ]),
    "Never put a secret in code, logs, commits or this conversation.",
  ].join("\n");
};
