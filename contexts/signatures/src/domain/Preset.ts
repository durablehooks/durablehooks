/**
 * A preset: a pattern filled in for one provider, under the provider's
 * name, with what a person is told about it.
 *
 * A preset is data and nothing else: no function anywhere in it, so it
 * can be listed, printed, sent to a browser and compared, and a test of
 * the registry walks each one to be sure. It names its pattern rather
 * than holding it. Each carries a worked example, the provider's
 * published one where there is one, which the registry's test verifies.
 */
import type { ReasonTag } from "./FailureReason.ts";
import type { PatternName, SettingsOf } from "./Patterns.ts";
import type { Headers } from "./SignedRequest.ts";

/** What a person is told of the secret they are asked for. */
export interface SecretDescription {
  /** What the provider calls it: "Signing secret". */
  readonly label: string;
  /** What it looks like, to tell it from the wrong one: "whsec_...". */
  readonly looksLike: string;
  /** Where at the provider it is found. */
  readonly foundAt: string;
}

/** A request the provider signed, and the secret it was signed with. */
export interface Example {
  /** Where the example comes from: the provider's documentation, or ours. */
  readonly from: string;
  readonly secret: string;
  /** When it is taken to have arrived, as an ISO time. */
  readonly at: string;
  readonly headers: Headers;
  readonly body: string;
}

interface PresetOf<P extends PatternName> {
  /** What a config file writes: `verify: "stripe"`. */
  readonly name: string;
  /** The provider's own name, for sentences: "Stripe". */
  readonly title: string;
  readonly pattern: P;
  readonly settings: SettingsOf[P];
  readonly secret: SecretDescription;
  /**
   * Where at the provider the address it sends to is given, beside the
   * secret's `foundAt`: "Developers, Webhooks, Add destination". Absent
   * where no one place is, as for a standard many senders follow.
   */
  readonly addressAt?: string;
  /** What to do about a reason, where this provider has a known trap. */
  readonly hints: Partial<Record<ReasonTag, string>>;
  readonly example: Example;
}

export type Preset = { readonly [P in PatternName]: PresetOf<P> }[PatternName];
