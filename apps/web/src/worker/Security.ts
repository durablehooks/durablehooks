/**
 * The security headers this origin sends, in one place, so the site, the
 * dashboard's document and the forwarder's own answers cannot drift apart.
 * Each adds what is its own: a content security policy, how long it may be
 * kept.
 */

/**
 * Sent with every response this Worker writes itself: no sniffing a type
 * from the body, HTTPS from now on, a referrer that leaves only the origin
 * behind, a window of its own, and none of the devices a page could ask for.
 */
export const base: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

/**
 * Sent with every document, with the policy it is served under. A document
 * is never framed: `frame-ancestors 'none'` in each policy says so to a
 * browser that reads policies, and `X-Frame-Options` to one that does not.
 */
export const forDocument = (
  policy: string,
): Readonly<Record<string, string>> => ({
  ...base,
  "content-security-policy": policy,
  "x-frame-options": "DENY",
});
