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
 */
import {
  OperatorActivity,
  OperatorDelivery,
  OperatorPresence,
} from "@durablehooks/api/AdminApi";
import type { Presence } from "@durablehooks/api/Presence";
import type { Activity } from "@durablehooks/delivery/application/Activity";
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

/** The counts, without the destinations' names. */
export const activity = (from: Activity): OperatorActivity =>
  new OperatorActivity({
    window: from.window,
    from: from.from,
    until: from.until,
    received: from.received,
    delivered: from.delivered,
    failed: from.failed,
    retried: from.retried,
    pending: from.pending,
    responseMillis: from.responseMillis,
    sources: from.sources.map((source) => ({
      source: source.source,
      received: source.received,
      delivered: source.delivered,
      failed: source.failed,
      retried: source.retried,
    })),
  });

/** Whether a machine is listening: not its name, nor who connected it. */
export const presence = (from: Presence): OperatorPresence =>
  new OperatorPresence({
    listening: from.listening !== null,
    online: from.listening?.online ?? false,
    connectedAt: from.listening?.connectedAt ?? null,
    heardAt: from.listening?.heardAt ?? null,
  });
