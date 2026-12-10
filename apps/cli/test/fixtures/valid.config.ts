import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/hooks" },
    slow: { url: "http://localhost:3000/slow", timeoutSeconds: 5, retries: 0 },
    mine: { url: "http://localhost:3000/mine", via: "listen" },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "stripe", destination: "slow" },
    { source: "stripe", destination: "mine" },
  ],
});
