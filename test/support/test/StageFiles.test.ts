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

/** A stage's state naming one Worker and one database. */
const stateOf = (stage: string, worker: string, database: string) => {
  file(
    `state/Durablehooks/${stage}/EnvironmentHost.json`,
    JSON.stringify({ attr: { workerName: worker } }),
  );
  file(
    `state/Durablehooks/${stage}/Control.json`,
    JSON.stringify({ attr: { databaseId: database } }),
  );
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
