/**
 * Which paths this origin passes on to the API Worker, untouched: the
 * management API and sign-in. The dashboard calls both on its own origin,
 * so the session cookie is this origin's own and the browser needs no
 * permission to send it across origins.
 *
 * A WebSocket upgrade is not passed on. The forwarder passes requests on
 * as ordinary requests, so the relay's upgrade through it could never be
 * upgraded, and the runtime answered it with a bare 500. It is refused
 * instead, saying where the relay is.
 */

/** Whether a request for this path belongs to the API Worker. */
export const isForwarded = (path: string): boolean =>
  path.startsWith("/v1/") || path.startsWith("/api/auth/");

/** Whether a request asks to be upgraded to a WebSocket. */
export const isUpgrade = (
  headers: Readonly<Record<string, string | undefined>>,
): boolean => headers["upgrade"]?.toLowerCase() === "websocket";
