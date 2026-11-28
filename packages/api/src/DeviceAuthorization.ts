/**
 * What the API and the CLI agree on for `dh login`, which signs the CLI in
 * through the browser with OAuth device authorization (RFC 8628). The
 * endpoints are the sign-in system's own, under `/api/auth`, so they are not
 * part of the `HttpApi` contract; these names are.
 */

/**
 * The one client allowed to ask for a device code: `dh`. It is public, like
 * every CLI's: it names the program and proves nothing.
 */
export const clientId = "durablehooks-cli";

/**
 * The address `dh login` gives a person, on the API's origin. The API sends
 * whoever opens it on to `dashboardPath`, on the origin the dashboard is
 * served from.
 */
export const pagePath = "/device";

/** The dashboard's page for approving a code, on the web Worker's origin. */
export const dashboardPath = "/app/device";
