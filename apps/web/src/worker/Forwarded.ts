/**
 * Which paths this origin passes on to the API Worker, untouched: the
 * management API and sign-in. The dashboard calls both on its own origin,
 * so the session cookie is this origin's own and the browser needs no
 * permission to send it across origins.
 *
 * Every header is passed on, `cf-connecting-ip` among them: Cloudflare
 * sets it on the request that reaches this Worker, and the sign-in
 * system's limits count by it (`apps/api/src/Auth.ts`). A forwarder that
 * dropped it would leave the dashboard's sign-in unlimited.
 *
 * A WebSocket upgrade on one of these paths (the relay's, which the
 * dashboard opens to watch an environment) is passed on too, but not the
 * way an ordinary request is. The forwarder re-sends an ordinary request
 * through an HTTP client and streams the body back, which an upgrade does
 * not survive. So `WebWorker.ts` hands an upgrade to the service binding
 * as the request the runtime gave it, and returns the API Worker's 101,
 * with its socket, as it came.
 */

/** Whether a request for this path belongs to the API Worker. */
export const isForwarded = (path: string): boolean =>
  path.startsWith("/v1/") || path.startsWith("/api/auth/");

/** Whether a request asks to be upgraded to a WebSocket. */
export const isUpgrade = (
  headers: Readonly<Record<string, string | undefined>>,
): boolean => headers["upgrade"]?.toLowerCase() === "websocket";
