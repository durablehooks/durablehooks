/** Private namespace. Only the API can select an instance, after validating its inbox reader. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Action, State, Config, Saved } from "@durablehooks/api/Sandbox";
import type { Effect } from "effect";
export interface SandboxRpc {
  readonly run: (
    expires: number,
    action: Action,
    revision: number,
    config?: Config,
    saved?: Saved,
  ) => Effect.Effect<State | 404 | 409 | 429>;
}
export class Sandbox extends Cloudflare.DurableObject<Sandbox, SandboxRpc>()(
  "Sandbox",
) {}
