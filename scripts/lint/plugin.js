/**
 * The rule that keeps one request from waiting on another's work.
 *
 * workerd cancels a request left waiting on work another request started,
 * and its sender sees a 500 (docs/pitfalls.md, "A request never waits on
 * work another request started"). Nothing local enforces that, so tests
 * pass and only a burst in production fails. `Effect.cached` and its
 * relatives, and Effect's `Cache` and `ScopedCache`, all make a second
 * caller wait on the first's, so code a Worker runs may not call them.
 * `bunfig.toml` says which files those are.
 *
 * It runs in `bun lint`, loaded from `bunfig.toml`.
 */

const isShared = (object, property) =>
  object === "Effect"
    ? property.startsWith("cached")
    : (object === "Cache" || object === "ScopedCache") &&
      property.startsWith("make");

const noSharedWork = {
  meta: {
    type: "problem",
    messages: {
      shared:
        "This makes a request wait on work another request started, which workerd cancels with a 500 (docs/pitfalls.md). Keep only finished values and let each request that misses do its own work, as apps/web/src/worker/Kept.ts and adapters/secrets-store/src/CachedOperatorList.ts do.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          !node.computed &&
          node.object.type === "Identifier" &&
          node.property.type === "Identifier" &&
          isShared(node.object.name, node.property.name)
        ) {
          context.report({ node, messageId: "shared" });
        }
      },
    };
  },
};

export default {
  meta: { name: "workers" },
  rules: { "no-shared-work": noSharedWork },
};
