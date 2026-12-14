/** Private namespace. Only the API can select an instance, after validating its inbox reader. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Action, State } from "@durablehooks/api/Sandbox";
import type { Effect } from "effect";
export interface SandboxRpc {
  readonly run: (
    expires: number,
    action: Action,
    revision: number,
  ) => Effect.Effect<State | 404 | 409 | 429>;
}
export class Sandbox extends Cloudflare.DurableObject<Sandbox, SandboxRpc>()(
  "Sandbox",
) {}
