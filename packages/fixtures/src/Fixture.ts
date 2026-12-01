/**
 * A fixture: one test event of one provider, as data a client sends and
 * the service signs (docs/signatures.md, "Fixtures").
 *
 * It names the provider it imitates by a preset's name (`stripe`), the
 * event as the provider writes it, says in a line what it is, and builds
 * the headers that provider sends with it, apart from the signature, and
 * a body shaped as the provider's real event is, from a time and fresh
 * identifiers (`Fresh`). The signature is never here: the service makes
 * it, with the source's own secret, when the event is sent.
 *
 * A fixture is recognisably a test (Stripe's `"livemode": false`,
 * Shopify's `"test": true`, example.com addresses and names), and holds
 * nothing that resembles a real secret, card number or person.
 */
import type { Fresh } from "./Fresh.ts";

/** What a fixture builds: headers by lower-case name, and a JSON body. */
export interface Built {
  readonly headers: Readonly<Record<string, string>>;
  /** The JSON text, as the provider sends it. */
  readonly body: string;
}

export interface Fixture {
  /** The preset whose provider it imitates: `stripe`, `github`, `shopify`. */
  readonly provider: string;
  /** The event as the provider names it: `payment_intent.succeeded`. */
  readonly event: string;
  /** What it is, in one line. */
  readonly description: string;
  readonly build: (fresh: Fresh) => Built;
}

/** A body as the provider sends it: JSON, compact. */
export const json = (value: unknown): string => JSON.stringify(value);
