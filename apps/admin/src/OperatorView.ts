/**
 * What an operator is shown of an environment's own data, built from what
 * its object answers the public API with.
 *
 * The object's answers carry more than an operator may see: a delivery's
 * whole URL, its destination's name, who is listening and from which
 * machine. Each function here copies the fields `AdminApi` lists into the
 * admin contract's own Schema, field by field, so nothing else crosses,
 * and a field the object gains later stays out until it is named here. Of
 * a URL only its host is kept: a chat webhook's URL has its secret in the
 * path, and a query can carry a token.
 *
 * What the object counts by destination it counts by the destination's
 * name, which is the tenant's: an operator is shown the same counts by the
 * host of each destination's URL instead, read from the environment's
 * routing, with destinations that share a host added together.
 *
 * Of a source, an operator is shown how it verifies (the preset's name, or
 * only the pattern's for one written out in the config file) and in which
 * mode, whether a secret is set, and its verdicts: never the secret's last
 * four, who set it, the destinations it is connected to, or its last
 * failure's request (docs/signatures.md, "Operators, usage, the canary").
 */
import {
  OperatorActivity,
  OperatorDelivery,
  type OperatorDeliveryPage,
  OperatorPresence,
  OperatorSource,
  OperatorSources,
  type OperatorSourceVerify,
} from "@durablehooks/api/AdminApi";
import type { Presence } from "@durablehooks/api/Presence";
import type {
  SourceOverview,
  SourcesOverview,
  SourceVerify,
} from "@durablehooks/api/Sources";
import type {
  Activity,
  DestinationActivity,
} from "@durablehooks/delivery/application/Activity";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";

/**
 * The host of a URL, with its port if it names one: never its path, query,
 * fragment, or the user and password a URL can carry before the host.
 * `null` for what is not a URL with a host.
 */
export const hostOf = (url: string): string | null => {
  if (!URL.canParse(url)) {
    return null;
  }
  const { host } = new URL(url);
  return host === "" ? null : host;
};

export const delivery = (from: Delivery): OperatorDelivery =>
  new OperatorDelivery({
    id: from.id,
    requestId: from.requestId,
    source: from.source,
    destinationHost: hostOf(from.url),
    via: from.via,
    status: from.status,
    createdAt: from.createdAt,
    completedAt: from.completedAt,
    readyAt: from.readyAt,
    attemptCount: from.attemptCount,
    lastOutcome: from.lastOutcome,
    lastDurationMillis: from.lastDurationMillis,
    responseStatus: from.responseStatus,
  });

/**
 * An environment's destinations as its routing has them now: each name and
 * its URL. Only the URL's host is ever kept.
 */
export type Destinations = Readonly<Record<string, { readonly url: string }>>;

/** What was delivered to one host, all its destinations together. */
type HostCounts = {
  host: string | null;
  delivered: number;
  failed: number;
  retried: number;
};

/**
 * The counts by destination, by host instead: each name mapped to its URL's
 * host in `destinations`, or `null` for a name routing no longer has, and
 * names sharing a host added together. Most failures first, then most
 * retried; otherwise in the order the object gave them.
 */
export const byHost = (
  counts: ReadonlyArray<DestinationActivity>,
  destinations: Destinations,
): Array<HostCounts> => {
  const hosts = new Map<string | null, HostCounts>();
  for (const each of counts) {
    const url = Object.hasOwn(destinations, each.destination)
      ? destinations[each.destination]?.url
      : undefined;
    const host = url === undefined ? null : hostOf(url);
    const sum = hosts.get(host) ?? {
      host,
      delivered: 0,
      failed: 0,
      retried: 0,
    };
    sum.delivered += each.delivered;
    sum.failed += each.failed;
    sum.retried += each.retried;
    hosts.set(host, sum);
  }
  return [...hosts.values()].sort(
    (a, b) => b.failed - a.failed || b.retried - a.retried,
  );
};

/** The counts, by host, without the destinations' names. */
export const activity = (
  from: Activity,
  destinations: Destinations,
): OperatorActivity =>
  new OperatorActivity({
    window: from.window,
    from: from.from,
    until: from.until,
    stepMillis: from.stepMillis,
    received: from.received,
    receivedBefore: from.receivedBefore,
    delivered: from.delivered,
    failed: from.failed,
    retried: from.retried,
    pending: from.pending,
    responseMillis:
      from.responseMillis === null
        ? null
        : { median: from.responseMillis.median, p95: from.responseMillis.p95 },
    steps: from.steps.map((step) => ({
      at: step.at,
      delivered: step.delivered,
      failed: step.failed,
      retried: step.retried,
    })),
    sources: from.sources.map((source) => ({
      source: source.source,
      received: source.received,
      delivered: source.delivered,
      failed: source.failed,
      retried: source.retried,
    })),
    destinations: byHost(from.destinations, destinations).map((each) => ({
      host: each.host,
      delivered: each.delivered,
      failed: each.failed,
      retried: each.retried,
    })),
  });

/** A page of deliveries, each as an operator may see it. */
export const deliveryPage = (from: {
  readonly items: ReadonlyArray<Delivery>;
  readonly next: OperatorDeliveryPage["next"];
}): OperatorDeliveryPage => ({
  items: from.items.map(delivery),
  next: from.next,
});

/** Whether a machine is listening: not its name, nor who connected it. */
export const presence = (from: Presence): OperatorPresence =>
  new OperatorPresence({
    listening: from.listening !== null,
    online: from.listening?.online ?? false,
    connectedAt: from.listening?.connectedAt ?? null,
    heardAt: from.listening?.heardAt ?? null,
  });

/**
 * How a source verifies: a preset by its name and title, anything else by
 * its pattern alone, so nothing the tenant wrote (a custom HMAC's header)
 * is named.
 */
const verifyOf = (from: SourceVerify): OperatorSourceVerify => ({
  scheme: from.preset?.name ?? from.pattern,
  title: from.preset?.title ?? null,
  pattern: from.pattern,
  mode: from.mode,
});

/** One source: how it verifies, whether it has a secret, its verdicts. */
export const source = (from: SourceOverview): OperatorSource =>
  new OperatorSource({
    name: from.name,
    inRouting: from.inRouting,
    verify: from.verify === null ? null : verifyOf(from.verify),
    secretSet: from.secret !== null,
    counts: {
      received: from.counts.received,
      verified: from.counts.verified,
      failed: from.counts.failed,
      held: from.counts.held,
    },
    heldNow: { count: from.heldNow.count, more: from.heldNow.more },
  });

/** An environment's sources, each as an operator may see it. */
export const sources = (from: SourcesOverview): OperatorSources =>
  new OperatorSources({
    from: from.from,
    until: from.until,
    sources: from.sources.map(source),
    unlisted: from.unlisted,
  });
