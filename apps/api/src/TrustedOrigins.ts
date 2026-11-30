/**
 * The origins whose pages may act with a person's session cookie: the web
 * Worker's, where the dashboard is, and the admin Worker's, where operators
 * sign in. Exactly the two the stack bound into this Worker
 * (`WebOrigin.ts`, `AdminOrigin.ts`): nothing a request carries adds to
 * them, and no address is built from a domain or a port.
 *
 * Sign-in trusts both (`Auth.ts`). The relay's upgrade (`RelayUpgrade.ts`)
 * is the one other place a cookie alone can act: a browser cannot set a
 * header on a WebSocket, so the dashboard's watcher is let in by its
 * cookie, and a cookie is sent whichever page opens the socket. So an
 * upgrade that carries no `Authorization` header must also carry an
 * `Origin`, compared here with `isTrusted`. It is given the web origin
 * alone: only the dashboard opens the relay, and the control plane is no
 * way in to a tenant's data.
 */
import { Effect, Option } from "effect";
import { adminOrigin } from "./AdminOrigin.ts";
import { toOrigin, webOrigin } from "./WebOrigin.ts";

/** The trusted origins, as the stack bound them; none while it is planned. */
export const trustedOrigins = Effect.gen(function* () {
  return [
    ...Option.toArray(yield* webOrigin),
    ...Option.toArray(yield* adminOrigin),
  ];
});

/**
 * Whether an `Origin` header names one of `trusted`. A missing header, or
 * `null` (what a browser sends from an opaque origin), is not trusted.
 */
export const isTrusted = (
  trusted: ReadonlyArray<string>,
  origin: string | undefined,
): boolean =>
  origin !== undefined && origin !== "" && trusted.includes(toOrigin(origin));
