import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  sources: { Stripe: { verify: "stripe" } },
  destinations: { app: { url: "http://localhost:3000/hooks" } },
  connections: [{ source: "stripe", destination: "app" }],
});
