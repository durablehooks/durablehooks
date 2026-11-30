/**
 * Where the list of operators is read from: the port behind `Operators`.
 *
 * The list is the deployment's, kept outside anything the service stores,
 * and whoever runs the service changes it without a deploy. So it is read
 * while the service runs, not given once when it starts, and a read can
 * fail. A read that fails is an error, never an empty list in its place:
 * an empty list means nobody, and nobody is what the caller must not be
 * told by mistake either, since sign-up asks it too (`SignInPolicy`).
 *
 * The adapter decides how fresh a read is. A deployed Worker reads a
 * Cloudflare secret, kept for a few seconds (`adapters/secrets-store`).
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer } from "effect";

export class OperatorList extends Context.Service<
  OperatorList,
  {
    /**
     * The list as the deployment wrote it: addresses separated by commas.
     * `Operators` reads it; nothing else should.
     */
    readonly read: Effect.Effect<string, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/OperatorList") {
  /** A list that never changes, for tests. */
  static readonly fixed = (text: string) =>
    Layer.succeed(
      OperatorList,
      OperatorList.of({ read: Effect.succeed(text) }),
    );
}
