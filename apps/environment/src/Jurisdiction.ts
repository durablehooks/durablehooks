/**
 * Where the stack's data is stored: Cloudflare's EU jurisdiction, on every
 * deployed stage. The environment objects and the dispatch queue are
 * restricted to it here; the control database names the same jurisdiction
 * in `adapters/d1/src/ControlDatabaseResource.ts`, which cannot import an
 * app.
 *
 * It is not configuration. Changing it replaces the queue and the database,
 * and makes every environment's object a new, empty one, so it is the same
 * on every stage. Local workerd ignores jurisdictions, so `alchemy dev` and
 * the tests behave as if it were unset.
 */

/** Accepted both as a Durable Object and as a Queue jurisdiction. */
export const jurisdiction = "eu";
