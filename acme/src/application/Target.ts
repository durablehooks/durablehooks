/**
 * Where Acme sends, and the routing that must be in force first.
 *
 * Where ingest is, Acme asks the API (`GET /v1/addresses`), as `dh` does,
 * and the environment's address is its slug, from the API too. A local
 * stack with sign-in off has no directory, so there, and only there, the
 * address is the identifier itself (`local` for the stack's default).
 *
 * The routing the scenarios need is applied by Acme itself: if what is in
 * force differs, it is replaced. Both answers are kept for ten minutes in
 * the isolate, so runs close together spend no fetch on either; a run that
 * cannot confirm the routing sends nothing, as its events would be judged
 * against routing that may not be there. Only a run asks: a tick, which
 * only checks, needs neither.
 *
 * What could not be learnt fails with a sentence of Acme's own
 * (`TargetError`), which a run answers its caller with.
 *
 * The scenarios whose sources the service verifies need more, and the
 * service may not have it yet: Acme and the service are deployed apart.
 * Routing names their sources in `sources`; one the service refuses with a
 * 400, for what it says, is applied again without those scenarios
 * (`Routing.unsigned`), and any other refusal changes nothing, so every
 * other scenario's routing is in force whatever becomes of theirs, and one
 * it keeps without `sources` is said as not yet available. Then each of
 * their sources is given the secret Acme signs it with
 * (`Signing.sourceSecret`), set only when the API lists another by its
 * last four, and the destination's signing secret is read
 * (`DestinationSecrets`). What came of it (`verifying`, a `Readiness`) is
 * kept for ten minutes as the routing is; until it is `Ready`, a run does
 * not send those scenarios, and says why.
 */
import { Clock, Context, Effect, Layer, Redacted, Ref, Schema } from "effect";
import { Mac } from "effect/crypto";
import * as Readiness from "../domain/Readiness.ts";
import * as Routing from "../domain/Routing.ts";
import * as Signing from "../domain/Signing.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import type { Budget } from "./Budget.ts";
import { DestinationSecrets } from "./DestinationSecrets.ts";
import { Service, type ServiceError } from "./Service.ts";
import { Settings } from "./Settings.ts";

/** How long an answer about where to send, or the routing, is kept. */
const keptMillis = 10 * 60_000;

/** The default environment of a local stack, addressed as `local`. */
const localEnvironment = "env_00000000000000000000000000";

/** What became of the routing: confirmed within ten minutes, read and the same, or applied. */
export type RoutingState = "confirmed" | "unchanged" | "applied";

/** Where to send, or the routing, could not be made sure of: why, in a sentence. */
export class TargetError extends Schema.TaggedError<TargetError>()(
  "TargetError",
  { message: Schema.String },
) {}

interface Kept {
  readonly base: { readonly value: string; readonly at: number } | null;
  readonly routingAt: number | null;
  /**
   * Whether the routing in force verifies the scenarios' sources, as the
   * last routing read or applied said; `null` until one has.
   */
  readonly sources: Readiness.Readiness | null;
  /** When their secrets were last confirmed, all of them. */
  readonly secretsAt: number | null;
}

/**
 * Whether routing was refused for what it says: a 400, the answer the API
 * gives routing it will not take (a payload its Schema refuses, or a
 * source's `verify` it cannot read, `InvalidVerify`), so possibly for
 * `sources` alone. Any other answer (a 401, a 403, a 429, a 5xx) says
 * nothing of `sources`: it is Acme's setup failing, and changes no
 * routing, or a retry still pending would go out unverified and the
 * service be reported wrong for what Acme did.
 */
const refusesSources = (error: ServiceError) => error.status === 400;

/** An endpoint the service does not have: it is from before. */
const missing = (error: ServiceError) => error.status === 404;

const outOfFetches = Readiness.unready(
  "its fetches for this run ran out first",
);

export class Target extends Context.Service<
  Target,
  {
    /**
     * `<ingest origin>/in/<address>`: as learnt now, or, if it cannot be,
     * as last learnt.
     */
    readonly base: (budget: Budget) => Effect.Effect<string, TargetError>;
    /** Makes the routing in force the scenarios'. */
    readonly routing: (
      budget: Budget,
    ) => Effect.Effect<RoutingState, TargetError>;
    /**
     * Readies what the scenarios whose sources verify need, after
     * `routing`: whether a run can send them now.
     */
    readonly verifying: (budget: Budget) => Effect.Effect<Readiness.Readiness>;
  }
>()("acme/application/Target") {
  static readonly layer = Layer.effect(
    Target,
    Effect.gen(function* () {
      const service = yield* Service;
      const settings = yield* Settings;
      const destinationSecrets = yield* DestinationSecrets;
      const mac = yield* Mac.Mac;
      const kept = yield* Ref.make<Kept>({
        base: null,
        routingAt: null,
        sources: null,
        secretsAt: null,
      });

      const address = service.address.pipe(
        Effect.catch((error) =>
          settings.apiKey === null
            ? Effect.succeed(
                settings.environmentId === localEnvironment
                  ? "local"
                  : settings.environmentId,
              )
            : Effect.fail(error),
        ),
      );

      const base = Effect.fn("Target.base")(function* (budget: Budget) {
        const now = yield* Clock.currentTimeMillis;
        const known = (yield* Ref.get(kept)).base;
        if (known !== null && now - known.at < keptMillis) {
          return known.value;
        }
        // Two lookups, made only if the budget has both, and each paid for
        // as it starts: the second is not made, nor counted, when the
        // first fails.
        if ((yield* budget.left) < 2) {
          return known !== null
            ? known.value
            : yield* new TargetError({
                message:
                  "Acme's fetch budget ran out before it could learn where to send.",
              });
        }
        const paid = <A, E>(lookup: Effect.Effect<A, E>) =>
          Effect.andThen(budget.take, lookup);
        const found = yield* Effect.all([
          paid(service.ingestOrigin),
          paid(address),
        ]).pipe(
          Effect.map(
            ([origin, at]) => `${origin.replace(/\/+$/, "")}/in/${at}`,
          ),
          Effect.result,
        );
        if (found._tag === "Success") {
          yield* Ref.update(kept, (current) => ({
            ...current,
            base: { value: found.success, at: now },
          }));
          return found.success;
        }
        yield* Effect.logWarning(
          "could not learn where to send",
          found.failure,
        );
        return known !== null
          ? known.value
          : yield* new TargetError({
              message: `Acme could not learn where to send from the service's API: ${found.failure.message}`,
            });
      });

      const routing = Effect.fn("Target.routing")(function* (budget: Budget) {
        const now = yield* Clock.currentTimeMillis;
        const confirmedAt = (yield* Ref.get(kept)).routingAt;
        if (confirmedAt !== null && now - confirmedAt < keptMillis) {
          return "confirmed" as const;
        }
        const scenarios = yield* Scenarios;
        const wanted = Routing.desired(scenarios, settings.origin);
        const signing = Routing.unsigned(scenarios).length !== scenarios.length;
        const spent = new TargetError({
          message:
            "Acme's fetch budget ran out before it could confirm its routing.",
        });
        if (!(yield* budget.take)) {
          return yield* spent;
        }
        const applied = yield* service.routing.pipe(Effect.result);
        if (applied._tag === "Failure") {
          yield* Effect.logWarning(
            "could not read the routing in force",
            applied.failure,
          );
          return yield* new TargetError({
            message: `Acme could not read its routing from the service's API: ${applied.failure.message}`,
          });
        }
        let state: RoutingState = "unchanged";
        let sources: Readiness.Readiness = Readiness.ready;
        if (!Routing.same(applied.success, wanted)) {
          if (!(yield* budget.take)) {
            return yield* spent;
          }
          const put = yield* service.applyRouting(wanted).pipe(Effect.result);
          if (put._tag === "Success") {
            if (signing && !Routing.keepsSources(put.success, wanted)) {
              // A service from before sources verified: it kept the rest.
              sources = Readiness.unavailable(
                "it applied Acme's routing without its sources' `verify`",
              );
            }
          } else if (signing && refusesSources(put.failure)) {
            // Refused for what it says, perhaps for `sources` alone: every
            // other scenario's routing is applied without the verifying
            // ones.
            if (!(yield* budget.take)) {
              return yield* spent;
            }
            const plain = Routing.desired(
              Routing.unsigned(scenarios),
              settings.origin,
            );
            sources = Readiness.unavailable(
              `applying routing with sources that verify was answered ${put.failure.status}: ${put.failure.message}`,
            );
            // Said before the routing is changed, not after: a run that
            // overlaps this one must never read the sources as ready while
            // the service routes without their `verify`. It stays said if
            // the write then fails, which only keeps two scenarios unsent.
            const refused = sources;
            yield* Ref.update(kept, (current) => ({
              ...current,
              sources: refused,
              secretsAt: null,
            }));
            const fallback = yield* service
              .applyRouting(plain)
              .pipe(Effect.result);
            if (fallback._tag === "Failure") {
              yield* Effect.logWarning(
                "could not apply the routing",
                fallback.failure,
              );
              return yield* new TargetError({
                message: `Acme could not apply its routing through the service's API: ${fallback.failure.message}`,
              });
            }
          } else {
            yield* Effect.logWarning(
              "could not apply the routing",
              put.failure,
            );
            return yield* new TargetError({
              message: `Acme could not apply its routing through the service's API: ${put.failure.message}`,
            });
          }
          state = "applied";
        }
        if (Readiness.noteOf(sources) !== null) {
          yield* Effect.logWarning(
            "the scenarios whose sources verify are not sent",
            Readiness.noteOf(sources),
          );
        }
        yield* Ref.update(kept, (current) => ({
          ...current,
          routingAt: now,
          sources,
          // Confirmed again below, with the routing as it is now.
          secretsAt: sources._tag === "Ready" ? current.secretsAt : null,
        }));
        return state;
      });

      /** What a call that failed comes to: the service's, or Acme's. */
      const failed = (doing: string, error: ServiceError) =>
        missing(error)
          ? Readiness.unavailable(`${doing} was answered 404`)
          : Readiness.unready(
              `${doing} failed: ${error.message.replace(/[.\s]+$/, "")}`,
            );

      const verifying = Effect.fn("Target.verifying")(function* (
        budget: Budget,
      ) {
        const signed = (yield* Scenarios).filter(
          (scenario) => scenario.signed !== undefined,
        );
        if (signed.length === 0) {
          return Readiness.ready;
        }
        const now = yield* Clock.currentTimeMillis;
        const known = yield* Ref.get(kept);
        if (known.sources === null) {
          return Readiness.unready("the routing in force could not be read");
        }
        if (known.sources._tag !== "Ready") {
          return known.sources;
        }
        if (known.secretsAt !== null && now - known.secretsAt < keptMillis) {
          return Readiness.ready;
        }
        const signingSecret = Redacted.value(settings.signingSecret);
        if (signingSecret === "") {
          return Readiness.unready("Acme has no signing secret");
        }
        // The secrets the environment has, by their last four: a source's
        // is set only when it is not already Acme's.
        if (!(yield* budget.take)) {
          return outOfFetches;
        }
        const listed = yield* service.secrets.pipe(Effect.result);
        if (listed._tag === "Failure") {
          return failed("listing the environment's secrets", listed.failure);
        }
        for (const source of new Set(signed.map((each) => each.source))) {
          const secret = yield* Signing.sourceSecret(
            signingSecret,
            source,
          ).pipe(Effect.provideService(Mac.Mac, mac));
          const set = listed.success.some(
            (entry) =>
              entry.kind === "source" &&
              entry.name === source &&
              entry.lastFour === Signing.lastFour(secret),
          );
          if (set) {
            continue;
          }
          if (!(yield* budget.take)) {
            return outOfFetches;
          }
          const put = yield* service
            .setSourceSecret(source, Redacted.make(secret))
            .pipe(Effect.result);
          if (put._tag === "Failure") {
            return failed(`setting ${source}'s secret`, put.failure);
          }
        }
        // Read now, so a receiver in this isolate need not, and so a
        // service that cannot show it is known before anything is sent.
        const receivers = signed
          .filter((scenario) => scenario.signed === "verified")
          .flatMap((scenario) => scenario.receivers.map((each) => each.name));
        for (const receiver of new Set(receivers)) {
          if (!(yield* budget.take)) {
            return outOfFetches;
          }
          const read = yield* destinationSecrets
            .get(receiver)
            .pipe(Effect.result);
          if (read._tag === "Failure") {
            return failed(`reading ${receiver}'s signing secret`, read.failure);
          }
        }
        // Another run may have applied routing without the sources while
        // these were waited on: ready only if they still verify.
        return yield* Ref.modify(
          kept,
          (current): [Readiness.Readiness, Kept] =>
            current.sources?._tag === "Ready"
              ? [Readiness.ready, { ...current, secretsAt: now }]
              : [
                  current.sources ??
                    Readiness.unready("the routing in force could not be read"),
                  current,
                ],
        );
      });

      return Target.of({ base, routing, verifying });
    }),
  );
}
