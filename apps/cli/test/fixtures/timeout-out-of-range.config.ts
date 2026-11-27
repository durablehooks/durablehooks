import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/hooks" },
    slow: { url: "http://localhost:3000/slow", timeoutSeconds: 31 },
  },
  connections: [{ source: "stripe", destination: "slow" }],
});
