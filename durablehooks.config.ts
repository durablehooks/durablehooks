/**
 * The routing this checkout uses while developing Durablehooks itself.
 * `bun dh apply` makes it the environment's routing; `bun scripts/receiver.ts`
 * is something for it to deliver to.
 */
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  destinations: {
    receiver: { url: "http://localhost:3000/webhooks" },
  },
  connections: [
    { source: "stripe", destination: "receiver" },
    { source: "github", destination: "receiver" },
  ],
});
