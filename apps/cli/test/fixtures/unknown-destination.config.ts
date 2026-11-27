// Written without `defineConfig`, which would reject this in the editor: the
// loader has to catch it on its own.
export default {
  destinations: { app: { url: "http://localhost:3000/hooks" } },
  connections: [{ source: "stripe", destination: "ap" }],
};
