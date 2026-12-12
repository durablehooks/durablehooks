/** Inputs for a simulated GitHub account. */
import { Redacted } from "effect";
import { providers } from "../../packages/api/src/Providers.ts";
import type { Provider } from "./Provider.ts";
export const github = {
  name: "github",
  title: providers.github.title,
  verify: "github",
  events: providers.github.defaults,
  token: Redacted.make("demo-github"),
  repository: "example/demo",
} as const satisfies Provider;
