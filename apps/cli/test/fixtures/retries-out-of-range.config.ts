import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/hooks", retries: 21 },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
