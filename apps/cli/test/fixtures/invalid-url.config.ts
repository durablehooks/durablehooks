import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: { app: { url: "not a url" } },
  connections: [{ source: "stripe", destination: "app" }],
});
