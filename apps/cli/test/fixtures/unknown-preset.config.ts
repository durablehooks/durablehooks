import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  sources: {
    // @ts-expect-error "strip" is not a preset's name.
    stripe: { verify: "strip" },
  },
  destinations: { app: { url: "http://localhost:3000/hooks" } },
  connections: [{ source: "stripe", destination: "app" }],
});
