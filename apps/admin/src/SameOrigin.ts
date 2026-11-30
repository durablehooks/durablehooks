/**
 * The control plane's guard against requests from other sites. A request
 * that can change something (any method but `GET`, `HEAD` and `OPTIONS`)
 * must carry an `Origin` equal to this Worker's own address, so a page
 * elsewhere cannot use an operator's cookie to act. A missing `Origin` is
 * refused too: every browser sends one on such a request.
 *
 * The address compared with is the one Alchemy binds into the Worker
 * (`Cloudflare.Worker.URL`), never one read from the request.
 */

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/** Whether a request with this method may change something. */
export const changesSomething = (method: string): boolean =>
  !safeMethods.has(method.toUpperCase());

/** An address as an origin: an origin has no path, so no trailing slash. */
export const toOrigin = (url: string): string => url.replace(/\/+$/, "");

/**
 * Whether a request may go on: one that changes nothing always may, and
 * one that does only from `self`. With no address of its own, as while
 * the stack is planned, nothing that changes anything is let through.
 */
export const allowed = (input: {
  readonly method: string;
  readonly origin: string | undefined;
  readonly self: string | undefined;
}): boolean =>
  !changesSomething(input.method) ||
  (input.self !== undefined &&
    input.self !== "" &&
    input.origin !== undefined &&
    input.origin === toOrigin(input.self));
