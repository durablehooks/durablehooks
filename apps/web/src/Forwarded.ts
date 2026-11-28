/**
 * Which paths this origin passes on to the API Worker, untouched: the
 * management API and sign-in. The dashboard calls both on its own origin,
 * so the session cookie is this origin's own and the browser needs no
 * permission to send it across origins.
 */

/** Whether a request for this path belongs to the API Worker. */
export const isForwarded = (path: string): boolean =>
  path.startsWith("/v1/") || path.startsWith("/api/auth/");
