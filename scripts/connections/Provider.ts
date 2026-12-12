/** Sample provider credentials and defaults for the offline walkthrough. */
import type { Redacted } from "effect";
import type { Provider as ProviderName } from "../../packages/api/src/Providers.ts";
export interface Subscription {
  readonly url: string;
  readonly event: string;
}

export interface Provider {
  readonly name: ProviderName;
  readonly title: string;
  readonly verify: ProviderName;
  readonly events: readonly [string, ...string[]];
  readonly token: Redacted.Redacted<string>;
  readonly sandbox?: boolean;
  readonly repository?: string;
}
