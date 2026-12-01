/**
 * What `StageFiles` finds of a stage, against a folder laid out the way
 * `alchemy dev` lays out `.alchemy/`, made for each test. Both test layers
 * remove what it finds, recursively, so it must find what a stage left and
 * nothing of anyone else's: another stage's Workers, the owner's database,
 * a log of another run.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import * as StageFiles from "../StageFiles.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "durablehooks-stage-files-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const file = (path: string, text = "") => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const folder = (path: string) =>
  mkdirSync(join(root, path), { recursive: true });

const d1 = "local/d1/cloudflare-runtime-D1DatabaseObject";
const databaseFile = (id: string) =>
  StageFiles.durableObjectFile("cloudflare-runtime-D1DatabaseObject", id);
const kv = `local/secrets-store/${StageFiles.secretsStoreNamespace}`;
const storeFile = (id: string) =>
  StageFiles.durableObjectFile(StageFiles.secretsStoreNamespace, id);

/** A stage's state naming one Worker, one database and one store. */
const stateOf = (
  stage: string,
  worker: string,
  database: string,
  store?: string,
) => {
  file(
    `state/Durablehooks/${stage}/EnvironmentHost.json`,
    JSON.stringify({ attr: { workerName: worker } }),
  );
  file(
    `state/Durablehooks/${stage}/Control.json`,
    JSON.stringify({ attr: { databaseId: database } }),
  );
  if (store !== undefined) {
    file(
      `state/Durablehooks/${stage}/OperatorsStore.json`,
      JSON.stringify({ attr: { storeId: store, storeName: "default" } }),
    );
  }
};

const footprint = (stage: string, remembered?: StageFiles.Names) =>
  Effect.runSync(StageFiles.footprint(stage, remembered, root)).map((path) =>
    path.slice(root.length + 1),
  );

describe("footprint", () => {
  test("lists what the stage's names own, and nothing of another stage's", () => {
    stateOf("dev_mine", "durablehooks-api-mine1", "db-mine");
    stateOf("dev_theirs", "durablehooks-api-theirs1", "db-theirs");
    for (const owner of ["mine", "theirs"]) {
      folder(`bundles/Durablehooks-dev_${owner}-ApiWorker`);
      folder(`local/cache/durablehooks-api-${owner}1`);
      folder(`local/durablehooks-api-${owner}1-Environment`);
      folder(`local/cache/alchemy-d1-gateway-db-${owner}`);
      file(`${d1}/${databaseFile(`db-${owner}`)}.sqlite`);
      file(`log/${owner}-pid1.ndjson`, `{"argv":["--stage","dev_${owner}"]}`);
    }
    // A name carrying the stage, cut short, is the stage's too.
    folder("local/cache/durablehooks-web-dev-mine-x7");
    file(`${d1}/metadata.sqlite`);

    expect(footprint("dev_mine").sort()).toEqual(
      [
        "bundles/Durablehooks-dev_mine-ApiWorker",
        "local/cache/alchemy-d1-gateway-db-mine",
        "local/cache/durablehooks-api-mine1",
        "local/cache/durablehooks-web-dev-mine-x7",
        `${d1}/${databaseFile("db-mine")}.sqlite`,
        "local/durablehooks-api-mine1-Environment",
        "log/mine-pid1.ndjson",
        "state/Durablehooks/dev_mine",
      ].sort(),
    );
  });

  test("includes what remembered names own, once the state has gone", () => {
    folder("local/cache/durablehooks-api-earlier");
    folder("local/durablehooks-api-earlier-Environment");
    folder("local/cache/durablehooks-api-someone");
    const remembered = StageFiles.noNames();
    remembered.workers.add("durablehooks-api-earlier");

    expect(footprint("dev_mine", remembered).sort()).toEqual([
      "local/cache/durablehooks-api-earlier",
      "local/durablehooks-api-earlier-Environment",
    ]);
  });

  test("lists the secrets store's files by its id, and nothing of another store's", () => {
    stateOf("dev_mine", "durablehooks-api-mine1", "db-mine", "dev:mine-1");
    stateOf("dev_theirs", "durablehooks-api-theirs1", "db-theirs", "dev:th-2");
    for (const store of ["dev:mine-1", "dev:th-2"]) {
      const dashed = store.replace(":", "-");
      folder(`local/cache/alchemy-secrets-store-gateway-${dashed}`);
      folder(`local/secrets-store/${store.replace(":", "_")}/blobs`);
      for (const suffix of ["", "-shm", "-wal"]) {
        file(`${kv}/${storeFile(store)}.sqlite${suffix}`);
      }
    }
    // Every store's namespace shares its metadata.
    file(`${kv}/metadata.sqlite`);

    const mine = footprint("dev_mine").filter(
      (path) => path.includes("secrets-store") || path.startsWith(kv),
    );
    expect(mine.sort()).toEqual(
      [
        "local/cache/alchemy-secrets-store-gateway-dev-mine-1",
        "local/secrets-store/dev_mine-1",
        `${kv}/${storeFile("dev:mine-1")}.sqlite`,
        `${kv}/${storeFile("dev:mine-1")}.sqlite-shm`,
        `${kv}/${storeFile("dev:mine-1")}.sqlite-wal`,
      ].sort(),
    );
  });

  test("names a store's object as the runtime does", () => {
    // Read from a stage's files on disk: the object of the store whose id
    // is `dev:678f0622-ca19-4b7d-b6de-58ee793eedb7`.
    expect(storeFile("dev:678f0622-ca19-4b7d-b6de-58ee793eedb7")).toBe(
      "44ee28f10a3b87f5527a176b653b8e3c774de7db330878af2e51fba0704b0618",
    );
    expect(StageFiles.storeFolder("dev:678f0622-ca19-4b7d")).toBe(
      "dev_678f0622-ca19-4b7d",
    );
  });

  test("includes a remembered store's files, once the state has gone", () => {
    folder("local/cache/alchemy-secrets-store-gateway-dev-earlier");
    folder("local/secrets-store/dev_earlier/blobs");
    file(`${kv}/${storeFile("dev:earlier")}.sqlite`);
    const remembered = StageFiles.noNames();
    remembered.stores.add("dev:earlier");

    expect(footprint("dev_mine", remembered).sort()).toEqual(
      [
        "local/cache/alchemy-secrets-store-gateway-dev-earlier",
        "local/secrets-store/dev_earlier",
        `${kv}/${storeFile("dev:earlier")}.sqlite`,
      ].sort(),
    );
  });

  test("lists no path that does not exist", () => {
    expect(footprint("dev_nothing")).toEqual([]);
  });
});

describe("unclaimedSince", () => {
  test("finds the control databases no stage names, made since the time given", () => {
    stateOf("dev_mine", "durablehooks-api-mine1", "db-mine");
    folder("local/cache/alchemy-d1-gateway-db-mine");
    folder("local/cache/alchemy-d1-gateway-db-lost");
    folder("local/cache/durablehooks-api-mine1");
    for (const suffix of ["", "-wal"]) {
      file(`${d1}/${databaseFile("db-mine")}.sqlite${suffix}`);
      file(`${d1}/${databaseFile("db-lost")}.sqlite${suffix}`);
    }
    file(`${d1}/metadata.sqlite`);

    const found = StageFiles.unclaimedSince(0, root).map((path) =>
      path.slice(root.length + 1),
    );

    expect(found.sort()).toEqual(
      [
        "local/cache/alchemy-d1-gateway-db-lost",
        `${d1}/${databaseFile("db-lost")}.sqlite`,
        `${d1}/${databaseFile("db-lost")}.sqlite-wal`,
      ].sort(),
    );
  });

  test("leaves files made before the time given", () => {
    folder("local/cache/alchemy-d1-gateway-db-old");
    file(`${d1}/${databaseFile("db-old")}.sqlite`);

    expect(StageFiles.unclaimedSince(Date.now() + 60_000, root)).toEqual([]);
  });
});

describe("mails", () => {
  test("lists the mail folder and everything in it, and nothing else", () => {
    file("local/email/text/one.txt", "a code");
    file("local/email/html/one.html", "<p>a code</p>");
    folder("local/cache/durablehooks-api-mine1");

    const found = [...StageFiles.mails(root)]
      .map((path) => path.slice(root.length + 1))
      .sort();

    expect(found).toEqual([
      "local/email",
      "local/email/html",
      "local/email/html/one.html",
      "local/email/text",
      "local/email/text/one.txt",
    ]);
  });

  test("is empty while nothing has been mailed", () => {
    expect(StageFiles.mails(root).size).toBe(0);
  });
});
