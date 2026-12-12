/** Inputs for a simulated Polar account. */
import { Redacted } from "effect";
import { providers } from "../../packages/api/src/Providers.ts";
import type { Provider } from "./Provider.ts";
export const polar = {
  name: "polar",
  title: providers.polar.title,
  verify: "polar",
  events: providers.polar.defaults,
  token: Redacted.make("demo-polar"),
  sandbox: true,
} as const satisfies Provider;
