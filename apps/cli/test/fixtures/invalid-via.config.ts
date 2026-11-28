import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: {
    // @ts-expect-error "local" is not a way a destination can be sent.
    app: { url: "http://localhost:3000/hooks", via: "local" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
