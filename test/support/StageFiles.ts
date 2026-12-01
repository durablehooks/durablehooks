/**
 * Everything `alchemy dev --stage <stage>` leaves in `.alchemy/`, found and
 * removed.
 *
 * Alchemy has no command that removes a dev stage: `alchemy destroy --stage`
 * deletes the stage's state and nothing else, and writes a log of its own.
 * What a stage leaves was found by running one and comparing `.alchemy/`
 * before and after:
 *
 * - `state/Durablehooks/<stage>/`: Alchemy's record of the stage.
 * - `bundles/Durablehooks-<stage>-<Worker>/`: each Worker's bundle.
 * - `local/cache/<worker name>/`: each Worker's cache simulator.
 * - `local/<worker name>-<Class>/`: a Durable Object namespace's SQLite
 *   files, here the environment objects.
 * - `local/cache/alchemy-d1-gateway-<database id>/`: the D1 gateway's cache.
 * - `local/d1/cloudflare-runtime-D1DatabaseObject/<id>.sqlite*`: the control
 *   database. `<id>` is what workerd derives from the database's id:
 *   HMAC-SHA256, keyed with the SHA-256 of the namespace's unique key, of the
 *   name for the first 16 bytes, and of those 16 bytes for the next 16.
 * - `local/cache/alchemy-secrets-store-gateway-<store id>/`: the cache of
 *   the gateway Alchemy boots to write the operators' secret into the
 *   local Secrets Store, and to delete it when the stage is destroyed.
 * - `local/secrets-store/<store id>/`: the store's blobs (an empty folder;
 *   the id spelt as a path, `dev:` as `dev_`).
 * - `local/secrets-store/cloudflare-runtime-secrets-store-KVNamespaceObject/<id>.sqlite*`:
 *   the store's values, in a KV namespace object addressed by the store's
 *   id, named as the control database's file is.
 * - `log/<time>-pid<pid>.ndjson`: the run log of `alchemy dev`.
 *
 * Worker names, the database id and the store id are random, so they are
 * read from the stage's state before it is removed. Only names that are in that state, or
 * that carry the stage's own random name, are ever removed.
 *
 * Two layers use this, so it lives outside both and imports nothing of
 * either, nor of Durablehooks: the end-to-end harness (`e2e/support/`),
 * which removes each `e2e_` stage it starts, and the integration layer
 * (`test/integration/preload.ts`), whose `@alchemy.run/test` destroy leaves
 * the same files behind on every run.
 */
import { createHash, createHmac } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";

/** Alchemy's state, bundles, logs and local simulator data. Gitignored. */
export const alchemy = join(
  new URL("../..", import.meta.url).pathname,
  ".alchemy",
);

const stack = "Durablehooks";

const StateFile = Schema.fromJsonString(
  Schema.Struct({
    attr: Schema.optionalKey(
      Schema.Struct({
        workerName: Schema.optionalKey(Schema.String),
        databaseId: Schema.optionalKey(Schema.String),
        storeId: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

const decodeState = Schema.decodeUnknownOption(StateFile);

/**
 * The unique key of the local Secrets Store's object namespace: the runtime
 * keeps every store in a KV namespace object, and names its folder by this.
 */
export const secretsStoreNamespace =
  "cloudflare-runtime-secrets-store-KVNamespaceObject";

const entries = (directory: string): ReadonlyArray<string> =>
  existsSync(directory) ? readdirSync(directory) : [];

/** The file name workerd gives a Durable Object addressed by name. */
export const durableObjectFile = (uniqueKey: string, name: string): string => {
  const key = createHash("sha256").update(uniqueKey).digest();
  const first = createHmac("sha256", key).update(name).digest().subarray(0, 16);
  const second = createHmac("sha256", key)
    .update(first)
    .digest()
    .subarray(0, 16);
  return Buffer.concat([first, second]).toString("hex");
};

/**
 * The folder the local Secrets Store keeps a store's blobs in: its id with
 * the characters a file name cannot have replaced, as the runtime's
 * `sanitisePath` does (`dev:<uuid>` is `dev_<uuid>`). Its other rules, for
 * dots, spaces and reserved names, never apply to an id Alchemy makes.
 */
export const storeFolder = (storeId: string): string =>
  storeId.replace(/[?<>*"'^/\\:|]/g, "_");

/** The name Alchemy gives a local gateway's cache, from the resource's id. */
const gateway = (prefix: string, id: string): string =>
  `${prefix}-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

/** The random names a stage gives its Workers, database and secrets store. */
export interface Names {
  readonly workers: Set<string>;
  readonly databases: Set<string>;
  readonly stores: Set<string>;
}

export const noNames = (): Names => ({
  workers: new Set(),
  databases: new Set(),
  stores: new Set(),
});

/**
 * Adds the names the stage's state holds now to `into`. A stage that is
 * destroyed and deployed again gets new names, so a caller that outlives
 * several deploys collects them as it goes.
 *
 * This and the functions below take the folder they look in, `.alchemy/`
 * unless told otherwise, so their tests can give them one of their own.
 */
export const remember = (
  stage: string,
  into: Names,
  root: string = alchemy,
): Names => {
  const { workers, databases, stores } = into;
  const directory = join(root, "state", stack, stage);
  for (const file of entries(directory).filter((name) =>
    name.endsWith(".json"),
  )) {
    const parsed = decodeState(readFileSync(join(directory, file), "utf8"));
    if (parsed._tag === "Some") {
      const { workerName, databaseId, storeId } = parsed.value.attr ?? {};
      if (workerName !== undefined) workers.add(workerName);
      if (databaseId !== undefined) databases.add(databaseId);
      if (storeId !== undefined) stores.add(storeId);
    }
  }
  return into;
};

/**
 * Every path in `.alchemy/` that belongs to the stage, as it is now: by the
 * names its state holds, and any remembered from earlier deploys. A path
 * that does not exist is not listed.
 */
export const footprint = (
  stage: string,
  remembered: Names = noNames(),
  root: string = alchemy,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.sync(() => {
    const at = (...parts: ReadonlyArray<string>) => join(root, ...parts);
    const { workers, databases, stores } = remember(
      stage,
      {
        workers: new Set(remembered.workers),
        databases: new Set(remembered.databases),
        stores: new Set(remembered.stores),
      },
      root,
    );
    // Physical names spell the stage with dashes, sometimes cut short.
    const token = `-${stage.replaceAll("_", "-")}-`;
    const found: Array<string> = [at("state", stack, stage)];

    for (const name of entries(at("bundles"))) {
      if (name.startsWith(`${stack}-${stage}-`))
        found.push(at("bundles", name));
    }
    for (const name of entries(at("local", "cache"))) {
      if (workers.has(name) || name.includes(token))
        found.push(at("local", "cache", name));
    }
    for (const name of entries(at("local"))) {
      const ownedBy = [...workers].some(
        (worker) => name === worker || name.startsWith(`${worker}-`),
      );
      if (ownedBy || name.includes(token)) found.push(at("local", name));
    }
    for (const id of databases) {
      found.push(at("local", "cache", gateway("alchemy-d1-gateway", id)));
      const file = durableObjectFile("cloudflare-runtime-D1DatabaseObject", id);
      for (const suffix of ["", "-shm", "-wal"]) {
        found.push(
          at(
            "local",
            "d1",
            "cloudflare-runtime-D1DatabaseObject",
            `${file}.sqlite${suffix}`,
          ),
        );
      }
    }
    for (const id of stores) {
      found.push(
        at("local", "cache", gateway("alchemy-secrets-store-gateway", id)),
        at("local", "secrets-store", storeFolder(id)),
      );
      const file = durableObjectFile(secretsStoreNamespace, id);
      for (const suffix of ["", "-shm", "-wal"]) {
        found.push(
          at(
            "local",
            "secrets-store",
            secretsStoreNamespace,
            `${file}.sqlite${suffix}`,
          ),
        );
      }
    }
    for (const name of entries(at("log"))) {
      // A run log names its stage near the start; read no further than that.
      const head = readFileSync(at("log", name))
        .subarray(0, 65_536)
        .toString("utf8");
      if (head.includes(`"${stage}"`) || head.includes(`--stage ${stage}`)) {
        found.push(at("log", name));
      }
    }
    return [...new Set(found)].filter((path) => existsSync(path));
  });

/**
 * The control database's files that no stage's state names and that were
 * made after `since` (milliseconds): a stage stopped while it was starting
 * can have made its database before its state recorded the database's id,
 * so `footprint` cannot find them by name. The secrets store needs no such
 * search: Alchemy makes a local store without a file, and records its id
 * before the secret that first writes to it is made. Every stage's state is
 * read, so
 * a database some stage still records (the owner's dev stage, another
 * run's) is never one of them. A stage starting at the same moment whose
 * state does not yet name its database could lose that database's cache;
 * the harness starts its two stacks together, so this is only reached when
 * one of them is stopped while both are starting.
 */
export const unclaimedSince = (
  since: number,
  root: string = alchemy,
): ReadonlyArray<string> => {
  const at = (...parts: ReadonlyArray<string>) => join(root, ...parts);
  const claimed = new Set<string>();
  for (const stackName of entries(at("state"))) {
    for (const stage of entries(at("state", stackName))) {
      const directory = at("state", stackName, stage);
      for (const file of entries(directory).filter((name) =>
        name.endsWith(".json"),
      )) {
        const parsed = decodeState(readFileSync(join(directory, file), "utf8"));
        const id =
          parsed._tag === "Some" ? parsed.value.attr?.databaseId : undefined;
        if (id !== undefined) claimed.add(id);
      }
    }
  }
  const gateways = new Set(
    [...claimed].map((id) => gateway("alchemy-d1-gateway", id)),
  );
  const files = new Set(
    [...claimed].map((id) =>
      durableObjectFile("cloudflare-runtime-D1DatabaseObject", id),
    ),
  );
  const madeSince = (path: string) => {
    try {
      return statSync(path).birthtimeMs >= since;
    } catch {
      return false;
    }
  };
  const found: Array<string> = [];
  for (const name of entries(at("local", "cache"))) {
    const path = at("local", "cache", name);
    if (
      name.startsWith("alchemy-d1-gateway-") &&
      !gateways.has(name) &&
      madeSince(path)
    ) {
      found.push(path);
    }
  }
  const d1 = at("local", "d1", "cloudflare-runtime-D1DatabaseObject");
  for (const name of entries(d1)) {
    const base = name.replace(/\.sqlite(-shm|-wal)?$/, "");
    if (base !== "metadata" && !files.has(base) && madeSince(join(d1, name))) {
      found.push(join(d1, name));
    }
  }
  return found;
};

/**
 * Where the local `send_email` simulator writes every message it is given:
 * `local/email/`, the text of a message under `text/` and its HTML under
 * `html/`, each in a file with a random name. The folder is the runtime's,
 * not a stage's, and no file in it names the stage that wrote it, so
 * `footprint` cannot find them: a caller compares `mails` before and after.
 */
export const mailFolder = (root: string = alchemy): string =>
  join(root, "local", "email");

/** Every file and folder under the mail folder now, the folder included. */
export const mails = (root: string = alchemy): ReadonlySet<string> => {
  const found = new Set<string>();
  const walk = (path: string) => {
    found.add(path);
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    }
  };
  if (existsSync(mailFolder(root))) walk(mailFolder(root));
  return found;
};

/** Removes everything the stage left, and returns what was removed. */
export const remove = (stage: string, startedAt?: number) =>
  Effect.flatMap(footprint(stage), (named) =>
    Effect.sync(() => {
      const paths = [
        ...named,
        ...(startedAt === undefined ? [] : unclaimedSince(startedAt)),
      ];
      for (const path of paths) {
        rmSync(path, { recursive: true, force: true });
      }
      return paths;
    }),
  );

/** Stages whose name starts with `prefix` and that have state or bundles. */
export const stagesOnDisk = (prefix: string) =>
  Effect.sync(() => {
    const stages = new Set(
      entries(join(alchemy, "state", stack)).filter((name) =>
        name.startsWith(prefix),
      ),
    );
    const bundle = new RegExp(`^${stack}-(${prefix}[a-z0-9]+)-`);
    for (const name of entries(join(alchemy, "bundles"))) {
      const match = bundle.exec(name);
      if (match?.[1] !== undefined) stages.add(match[1]);
    }
    return [...stages];
  });

/**
 * The entries a stage can add to `.alchemy/`, one level deep in each place
 * it writes. Compared before and after a stage, it shows what was added
 * even once the stage's state, which names its files, is gone.
 */
export const listing = Effect.sync(() => {
  const places = [
    ["state", stack],
    ["bundles"],
    ["local"],
    ["local", "cache"],
    ["local", "d1", "cloudflare-runtime-D1DatabaseObject"],
    ["local", "secrets-store"],
    ["local", "secrets-store", secretsStoreNamespace],
    ["log"],
    ["e2e"],
  ];
  return new Set(
    places.flatMap((place) =>
      entries(join(alchemy, ...place)).map((name) =>
        join(alchemy, ...place, name),
      ),
    ),
  );
});
