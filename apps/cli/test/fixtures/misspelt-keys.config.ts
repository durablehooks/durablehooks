import { defineConfig } from "../../src/config.ts";

// Every key here is a real one misspelt, as a file written without the
// types (a .js config, or one built at run time) can be. Each would
// otherwise be dropped, and its setting silently not applied.
export default defineConfig({
  source: { stripe: { verify: "stripe" } },
  destinations: {
    // @ts-expect-error timeoutSeconds, misspelt.
    app: { url: "http://localhost:3000/hooks", timeoutSecond: 5 },
  },
  // @ts-expect-error destination is given; destinaton is a misspelling.
  connections: [{ source: "stripe", destination: "app", destinaton: "x" }],
  // @ts-expect-error verify, misspelt.
  sources: { github: { verfiy: "github" } },
});
