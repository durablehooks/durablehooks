import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  sources: {
    stripe: { verify: "stripe" },
    github: { verify: { as: "github", mode: "report" } },
    internal: {
      verify: {
        as: "hmac",
        algorithm: "sha256",
        encoding: "hex",
        signature: { header: "x-internal-signature" },
        signed: ["body"],
      },
    },
    // Said nothing of: not verified.
    quiet: {},
  },
  destinations: {
    app: { url: "http://localhost:3000/hooks" },
  },
  // `github` and `internal` have no connection, and `shopify` is in none.
  connections: [
    { source: "stripe", destination: "app" },
    { source: "shopify", destination: "app" },
  ],
});
