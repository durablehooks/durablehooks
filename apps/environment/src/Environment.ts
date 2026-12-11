/**
 * The environment object's contract: its name, and the errors its calls
 * can fail with. The calls themselves, and the Schemas of what crosses with
 * them, are `EnvironmentRpc.ts`. Nothing here runs.
 *
 * Workers that call the object import this file to bind to it, with
 * `EnvironmentClient` to call it, and `EnvironmentRpc.ts` for
 * `EnvironmentGone` and the Schemas of what crosses. Only the host Worker
 * imports `EnvironmentLive`, so the object's code is bundled into exactly
 * one Worker.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { environmentErrors } from "./EnvironmentErrors.ts";
import type { EnvironmentRpc } from "./EnvironmentRpc.ts";

/**
 * One instance per environment, named by its `EnvironmentId`. It holds that
 * environment's database, and everything that reads or writes the
 * environment's data goes through it, one call at a time.
 */
export class Environment extends Cloudflare.DurableObject<
  Environment,
  EnvironmentRpc
>()("Environment", {
  errors: environmentErrors,
}) {}
