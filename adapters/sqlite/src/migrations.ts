/**
 * Where the committed migrations of the environment database live, for the
 * two hosts that apply them.
 */

/**
 * The absolute path on this machine. For a host that reads the files when it
 * opens a database, as `BunDatabase` does.
 */
export const migrationsFolder = new URL("../migrations", import.meta.url)
  .pathname;

/**
 * The path from the workspace root, where `alchemy` runs. For the environment
 * object: Alchemy reads the files while deploying and embeds them in the
 * Worker, then finds them again inside the Worker by this same string. An
 * absolute path would differ between the two, and the object would start
 * without its migrations.
 */
export const migrationsFromWorkspaceRoot = "adapters/sqlite/migrations";
