/**
 * What CI's Cloudflare token may do: exactly what a deploy of the
 * Durablehooks stack does to the account today, on that one account, and
 * nothing more. CI deploys `prod` on every merge to `main`, from a runner
 * anyone with a merged change can steer, so the token is as narrow as the
 * stack allows.
 *
 * The list is here, as data, so it is reviewed with the change that needs
 * it. A change to the stack that needs a new kind of resource or binding
 * (an R2 bucket, a KV namespace, a custom domain) adds its permission here
 * in the same pull request, and whoever runs the service runs the
 * bootstrap before it merges: the token is updated in place, its value is
 * unchanged, and the deploy after the merge has what it needs. Otherwise
 * that deploy fails with a 403, possibly after applying the rest, and no
 * test catches it: the tests run in local simulators, and pull requests
 * never see the token.
 *
 * Every group named here is account-wide (`com.cloudflare.api.account`),
 * which is what the policy grants on: a zone's group would need a policy
 * of its own, on the zone.
 */
import type { Policy } from "@alchemy.run/cloudflare/ApiToken/Common";
import type { PermissionGroupName } from "@alchemy.run/cloudflare/ApiToken/PermissionGroups";

export const ciDeployPermissions = [
  // Every Worker (the meter, which binds both databases and consumes two
  // queues, the alerter, and the notifier, among them), the environments' Durable
  // Object, their `workers.dev` addresses, the notifier's cron triggers (a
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

/** The policies the token is made with, on the one account. */
export const ciDeployPolicies = (accountId: string): Array<Policy> => [
  {
    effect: "allow",
    permissionGroups: [...ciDeployPermissions],
    resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
  },
];
