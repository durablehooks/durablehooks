/**
 * Where the dashboard is served: the web Worker's origin, which the admin
 * Worker needs for one thing, the link in the mail an address is sent when
 * an operator lets it sign up (`SignUpAllowlist`): the dashboard's
 * sign-up, with the address.
 *
 * Nobody states it. The stack gives the admin Worker the web Worker's `url`
 * as Alchemy reports it, as a plain-text binding (`bind`, called from
 * `alchemy.run.ts`), as it gives the API Worker the same
 * (`apps/api/src/WebOrigin.ts`), and only on a deployment that sends mail
 * (`MailFrom`): without mail nothing here links anywhere. It is never built
 * from a request or a domain.
 *
 * It is read from the Worker's environment, not through `Config`, so a
 * variable of the same name in the shell that deploys is never bound in its
 * place. While the stack is planned it is unknown; a running Worker that
 * had none would send no invitations.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as MailFrom from "@durablehooks/email/MailFrom";
import type { Output } from "alchemy";
import { Effect, Option } from "effect";

/** The name the web origin is bound to the admin Worker under. */
export const bindingName = "DURABLEHOOKS_WEB_ORIGIN";

/**
 * Gives the admin Worker the web Worker's address, if the deployment sends
 * mail. Called by the stack, where both Workers are in hand; it only
 * records a binding for the deploy.
 */
export const bind = (admin: Cloudflare.Worker, webUrl: Output<string>) =>
  Effect.gen(function* () {
    if (Option.isNone(yield* MailFrom.setting)) {
      return;
    }
    yield* admin.bind`DashboardOrigin`({
      bindings: [{ type: "plain_text", name: bindingName, text: webUrl }],
    });
  });

/** The dashboard's origin this Worker was given, once it is running. */
export const dashboardOrigin = Effect.gen(function* () {
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  const value: unknown = env[bindingName];
  return typeof value === "string" && value !== ""
    ? Option.some(value.replace(/\/+$/, ""))
    : Option.none<string>();
});
