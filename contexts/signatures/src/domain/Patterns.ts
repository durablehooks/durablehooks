/**
 * Every pattern, by the name a config file gives it (`{ as: "hmac" }`):
 * the one list of ways a request can prove who sent it.
 *
 * A pattern is code, and there are few. A new one (a key pair, a
 * signature over the address) is a module on `Pattern.ts` and its line
 * here; nothing else changes.
 */
import type { Pattern } from "./Pattern.ts";
import { Basic, type Settings as BasicSettings } from "./patterns/Basic.ts";
import { Hmac, type Settings as HmacSettings } from "./patterns/Hmac.ts";
import { Token, type Settings as TokenSettings } from "./patterns/Token.ts";

/** Each pattern's settings, by its name. */
export interface SettingsOf {
  readonly hmac: HmacSettings;
  readonly token: TokenSettings;
  readonly basic: BasicSettings;
}

export type PatternName = keyof SettingsOf;

export const patterns: { readonly [P in PatternName]: Pattern<SettingsOf[P]> } =
  {
    hmac: Hmac,
    token: Token,
    basic: Basic,
  };

/** How a person is told of a pattern a source writes out. */
export const titles: Record<PatternName, string> = {
  hmac: "an HMAC signature",
  token: "a shared token",
  basic: "basic authentication",
};
