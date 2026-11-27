import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/hooks" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
