/**
 * What the token Acme's CI deploys with may do: exactly what a deploy of
 * Acme's stack (`acme/acme.run.ts`) does to its account today, on that one
 * account, and nothing more. That account is not the service's: Acme is a
 * customer of the service, deployed apart, so this token can touch nothing
 * of Durablehooks itself.
 *
 * The list is here, as data, beside the service's own (`CiDeployToken.ts`),
 * and for the same reason: a change to Acme's stack that needs a new kind
 * of resource adds its permission here in the same pull request, and
 * whoever runs the service runs `bun run bootstrap:acme` before it merges.
 *
 * Every group named here is account-wide (`com.cloudflare.api.account`).
 */
import type { Policy } from "@alchemy.run/cloudflare/ApiToken/Common";
import type { PermissionGroupName } from "@alchemy.run/cloudflare/ApiToken/PermissionGroups";

export const acmeCiPermissions = [
  // Acme's one Worker, its cron and its `workers.dev` address, and the
  // state store, itself a Worker that CI reads the stack's state through.
  "Workers Scripts Write",
  // The ledger: made, migrated and queried through D1's own API.
  "D1 Write",
  // Write, not Read, though nothing in the store is changed: CI reads the
  // state store's credentials by binding them to a preview Worker, and a
  // Worker with a Secrets Store binding is refused from a token that can
  // only read.
  "Secrets Store Write",
] as const satisfies ReadonlyArray<PermissionGroupName>;

/** The policies the token is made with, on the one account. */
export const acmeCiPolicies = (accountId: string): Array<Policy> => [
  {
    effect: "allow",
    permissionGroups: [...acmeCiPermissions],
    resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
  },
];
