/**
 * A scenario: a kind of event Acme keeps sending, and what must happen to
 * each. One file per scenario under `src/scenarios/`, listed in
 * `Scenarios.ts`; adding coverage is adding a file and listing it.
 *
 * Everything about a scenario is in its one value: how often it sends,
 * where, what the body is, which receivers its source is connected to,
 * how each answers. The routing Acme applies (`Routing.ts`), what each
 * receiver answers, and what the checker expects all come from it, through
 * the plan written when an event is sent (`Plan.ts`).
 */
import type { AnswerPlan } from "./Answer.ts";
import {
  type BodyKind,
  defaultLimits,
  type Limits,
  Plan,
  PlannedDestination,
  type Provider,
  type Signed,
} from "./Plan.ts";

/** The service's timeout for a destination that does not set one. */
export const defaultTimeoutSeconds = 30;

/** One of Acme's receivers, as a destination of the scenario's source. */
export interface ScenarioReceiver {
  /** Also the destination's name in routing, and the path `/hooks/<name>`. */
  readonly name: string;
  /** Set in routing when given; the service's default otherwise. */
  readonly timeoutSeconds?: number;
  readonly answers: AnswerPlan;
}

export interface Scenario {
  /** Short and stable: it names the events, and the report's rows. */
  readonly name: string;
  /** What must happen to each of its events, in one sentence. */
  readonly expects: string;
  /** Events an hour at volume 1, spread evenly over the hour. */
  readonly perHour: number;
  /** The source it sends to, which only it uses. */
  readonly source: string;
  readonly provider: Provider;
  /** The body of its `n`th event of a minute. */
  readonly body: (n: number) => BodyKind;
  readonly receivers: ReadonlyArray<ScenarioReceiver>;
  /** Once delivered, Acme replays the delivery through the API. */
  readonly replay: boolean;
  /**
   * The volume scenario: only one event in N is read back from the API
   * (`ACME_STEADY_SAMPLE`). Every other scenario's events all are.
   */
  readonly sampled: boolean;
  /**
   * Its source verifies as Stripe's, in `enforce` mode, with a secret Acme
   * sets (`Signed`). Absent: the source does not verify, and the
   * provider's signature must arrive as it was sent.
   */
  readonly signed?: Signed;
}

/** The headers every event carries of the sender's own. */
export const acmeEventHeader = "x-acme-event";

/**
 * Proof that Acme named the event in `x-acme-event`: the event's token
 * (`Signing.eventToken`). An event's name can be worked out from the
 * clock, so a receiver takes an arrival only with this beside it.
 */
export const acmeTokenHeader = "x-acme-token";

/**
 * A header a proxy sets about the connection it took a request on. The
 * service drops every `x-forwarded-*` header, so this one, set by Acme,
 * must never reach a receiver.
 */
export const hopHeader = "x-forwarded-host";

const providerHeaders: Record<Provider, ReadonlyArray<string>> = {
  stripe: ["stripe-signature"],
  github: ["x-hub-signature-256", "x-github-event", "x-github-delivery"],
};

/** The headers of the sender's that must arrive at a receiver. */
export const ownHeaders = (provider: Provider): ReadonlyArray<string> => [
  "content-type",
  "user-agent",
  acmeEventHeader,
  ...providerHeaders[provider],
];

/** The plan of one event of a scenario, as it is sent. */
export const planOf = (
  scenario: Scenario,
  input: {
    readonly body: BodyKind;
    readonly bodyHash: string;
    readonly waits: ReadonlyArray<number>;
    readonly readApi: boolean;
    readonly limits?: Limits;
  },
): Plan =>
  new Plan({
    scenario: scenario.name,
    expects: scenario.expects,
    source: scenario.source,
    provider: scenario.provider,
    body: input.body,
    bodyHash: input.bodyHash,
    ownHeaders: ownHeaders(scenario.provider),
    hopHeader,
    destinations: scenario.receivers.map(
      (receiver) =>
        new PlannedDestination({
          receiver: receiver.name,
          timeoutSeconds: receiver.timeoutSeconds ?? defaultTimeoutSeconds,
          answers: receiver.answers,
        }),
    ),
    waits: input.waits,
    replay: scenario.replay,
    readApi: input.readApi,
    limits: input.limits ?? defaultLimits,
    ...(scenario.signed === undefined ? {} : { signed: scenario.signed }),
  });
