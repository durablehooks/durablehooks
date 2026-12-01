import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  // @ts-expect-error toleranceSeconds, misspelt.
  sources: { stripe: { verify: { as: "stripe", tolerancSeconds: 600 } } },
  destinations: { app: { url: "http://localhost:3000/hooks" } },
  connections: [{ source: "stripe", destination: "app" }],
});
