import { defineConfig } from "../../src/config.ts";

export default defineConfig({
  destinations: {
    // @ts-expect-error: the misspelling the file is checked for
    app: { url: "http://localhost:3000/hooks", retrys: 3 },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
