/** Temporary captures never have access to tenant routing, credentials,
 * queues or usage. One object per SHA-256 digest of a random reader key. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { History } from "@durablehooks/api/GuestInbox";
import type { Effect } from "effect";
import { jurisdiction } from "./Jurisdiction.ts";

export interface GuestRpc {
  readonly create: () => Effect.Effect<number>;
  readonly inspect: () => Effect.Effect<typeof History.Type | null>;
  readonly capture: (
    contentType: string,
    body: string,
  ) => Effect.Effect<number>;
}

export class GuestInbox extends Cloudflare.DurableObject<
  GuestInbox,
  GuestRpc
>()("GuestInbox") {}

export const client =
  (objects: {
    readonly jurisdiction: (where: typeof jurisdiction) => {
      readonly getByName: (name: string) => GuestRpc;
    };
  }) =>
  (address: string) =>
    objects.jurisdiction(jurisdiction).getByName(address);

export { Address, maxBytes } from "@durablehooks/api/GuestInbox";
