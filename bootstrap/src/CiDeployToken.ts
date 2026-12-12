/**
 * What CI's Cloudflare token may do: exactly what a deploy of the
 * Durablehooks stack does to the account today, on that one account, and
 * nothing more. CI deploys `prod` on every merge to `main`, from a runner
 * anyone with a merged change can steer, so the token is as narrow as the
 * stack allows.
 *
 * The list is here, as data, so it is reviewed with the change that needs
 * it. A change to the stack that needs a new kind of resource or binding
 * (an R2 bucket, a KV namespace, a DNS record) adds its permission here
 * in the same pull request, and whoever runs the service runs the
 * bootstrap before it merges: the token is updated in place, its value is
 * unchanged, and the deploy after the merge has what it needs. Otherwise
 * that deploy fails with a 403, possibly after applying the rest, and no
 * test catches it: the tests run in local simulators, and pull requests
 * never see the token.
 *
 * The token has two policies. The account's groups are granted on the one
 * account (`com.cloudflare.api.account.<id>`). A zone's groups cannot be:
 * Cloudflare grants them only on zones, so they have a policy of their own,
 * on the service's one zone (`Domain.ts`) and no other, for the Workers'
 * custom domains (`DURABLEHOOKS_DOMAIN` in `deploy.yml`).
 */
import type { Policy } from "@alchemy.run/cloudflare/ApiToken/Common";
import type { PermissionGroupName } from "@alchemy.run/cloudflare/ApiToken/PermissionGroups";

export const ciDeployPermissions = [
  // Every Worker (the meter, which binds both databases and consumes two
  // queues, the alerter, and the notifier, among them), the environments' Durable
  // Object, their `workers.dev` addresses, the notifier's and billing's cron triggers (a
  // Worker's schedules are a setting of its script), every Worker's tail
  // consumer, the notifier (`tail_consumers` is a setting of the script
  // too, uploaded with it), and the state store, itself a Worker that CI
  // reads the stack's state through.
  "Workers Scripts Write",
  // Both databases, the control database and the Usage database (the
  // ledger): made, migrated and queried through D1's own API. Both are in
  // the EU jurisdiction, which needs no permission of its own.
  "D1 Write",
  // The dispatch queue, the usage queue and its dead-letter queue, the
  // notices queue, the alerts queue, and their consumers (the usage queue's names its
  // dead-letter queue, a setting of the consumer), all through the Queues
  // API, in the EU jurisdiction too. And each deploy's start and end, which
  // `deploy.yml` puts on the notices queue for the notifier to post,
  // finding the queue by its name: listing queues and sending a message
  // are both within this group.
  "Queues Write",
  // Write, not Read, though nothing in the store is changed: a Worker with
  // a Secrets Store binding is refused from a token that can only read.
  // The admin, API and notifier Workers bind the operators' list, the
  // environment Worker the secrets key, and CI reads the state store's
  // credentials by binding them to a preview Worker.
  "Secrets Store Write",
] as const satisfies ReadonlyArray<PermissionGroupName>;

export const ciDeployZonePermissions = [
  // Finding the zone a Worker's custom domain is in: Alchemy looks it up
  // by name (`GET /zones?name=`) for each hostname the stack gives a
  // Worker, the site at the domain and `api.`, `in.` and `admin.`.
  "Zone Read",
  // Attaching those hostnames to their Workers, and moving or removing
  // one: Cloudflare asks for this group on every zone a deploy changes a
  // custom domain in. A custom domain's DNS record and certificate are
  // Cloudflare's to make with it, so no DNS or SSL group is needed.
  "Workers Routes Write",
  // The redirect from `www.` to the domain: Alchemy writes it as a rule in
  // the zone's `http_request_dynamic_redirect` ruleset (a Worker's
  // `domain.redirects`), which only this group may read and change.
  "Dynamic URL Redirects Write",
] as const satisfies ReadonlyArray<PermissionGroupName>;

/**
 * The policies the token is made with: the account's groups on the one
 * account, and the zone's on the one zone.
 */
export const ciDeployPolicies = (
  accountId: string,
  zoneId: string,
): Array<Policy> => [
  {
    effect: "allow",
    permissionGroups: [...ciDeployPermissions],
    resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
  },
  {
    effect: "allow",
    permissionGroups: [...ciDeployZonePermissions],
    resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" },
  },
];
