/**
 * Where the control plane is, so a notice of what an operator did can link
 * to that thing's history in its Log (docs/notices.md, "The operator
 * audit").
 *
 * Nobody states it. The stack gives this Worker the admin Worker's `url`
 * as Alchemy reports it, as a plain-text binding (`bind`, called from
 * `alchemy.run.ts`), as it gives the API Worker the same address
 * (`apps/api/src/AdminOrigin.ts`, which an app may not import). It is read
 * from the Worker's environment, not through `Config`, so a variable of
 * the same name in the shell that deploys is never bound in its place.
 * While the stack is planned it is unknown, and a notifier that was given
 * none words its notices without the link.
 *
 * The links are the control plane's own addresses for its Log, narrowed
 * (`historyHref` and the `Log` route in `apps/web/src/admin/routes.ts`,
 * which this Worker cannot import: change one, change the other). Its
 * router writes the narrowing as an ordinary query, as `URLSearchParams`
 * does.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Output } from "alchemy";
import { Effect, Option } from "effect";

/** The name the admin origin is bound to this Worker under. */
export const bindingName = "DURABLEHOOKS_ADMIN_ORIGIN";

/**
 * Gives the notifier the admin Worker's address. Called by the stack; it
 * only records a binding for the deploy.
 */
export const bind = (notifier: Cloudflare.Worker, adminUrl: Output<string>) =>
  notifier.bind`AdminOrigin`({
    bindings: [{ type: "plain_text", name: bindingName, text: adminUrl }],
  });

/** An address as an origin: without the slashes it may end with. */
const toOrigin = (url: string): string => url.replace(/\/+$/, "");

/** The admin origin this Worker was given, once it is running. */
export const adminOrigin = Effect.gen(function* () {
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  const value: unknown = env[bindingName];
  return typeof value === "string" && value !== ""
    ? Option.some(toOrigin(value))
    : Option.none<string>();
});

/** The Log, narrowed to what was done to one thing: its history. */
export const historyUrl = (
  origin: string,
  target: { readonly kind: string; readonly id: string },
): string =>
  `${origin}/log?${new URLSearchParams({ targetKind: target.kind, targetId: target.id })}`;

/**
 * The Log, narrowed to one operator's address and one action: their
 * sign-ins, or an action done to nothing in particular.
 */
export const operatorUrl = (
  origin: string,
  operator: string,
  action: string,
): string => `${origin}/log?${new URLSearchParams({ operator, action })}`;
