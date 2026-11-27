/**
 * The routing this checkout uses while developing Durablehooks itself.
 * `bun dh apply` makes it the environment's routing; `bun e2e/acme.ts` is
 * something for it to deliver to, and records what arrives.
 */
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/hooks/app" },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "github", destination: "app" },
  ],
});
