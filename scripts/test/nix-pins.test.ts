/**
 * `nix/pins.json` is only ever a consequence of where the repository says
 * each tool's version: the Bun of `packageManager`, the Node floor, and
 * the TLC jar `scripts/formal.ts` pins. Bumping one without running
 * `bun run nix:pins` would give the Nix shell, and the CI jobs that run
 * in it, a different tool from everyone else's, so it fails here.
 */
import { describe, expect, test } from "bun:test";
import { tlc } from "../formal.ts";
import {
  nodeFloor,
  pinnedBun,
  type Pins,
  pinsPath,
  systems,
} from "../nix-pins.ts";

const pins = (await Bun.file(pinsPath).json()) as Pins;

const workflows = await Array.fromAsync(
  new Bun.Glob(".github/workflows/*.yml").scan({
    cwd: `${import.meta.dir}/../..`,
    absolute: true,
  }),
);

describe("nix/pins.json", () => {
  test("pins the Bun package.json names, for every system", async () => {
    const bun = await pinnedBun();
    expect(pins.bun.version).toBe(bun);
    for (const system of Object.keys(systems)) {
      const fetched = pins.bun.systems[system as keyof typeof systems];
      expect(fetched.url).toContain(`-${bun}.tgz`);
      expect(fetched.hash).toStartWith("sha512-");
    }
  });

  test("pins the Node floor, for every system", () => {
    expect(pins.node.version).toBe(nodeFloor);
    for (const system of Object.keys(systems)) {
      const fetched = pins.node.systems[system as keyof typeof systems];
      expect(fetched.url).toContain(`/v${nodeFloor}/`);
      expect(fetched.hash).toStartWith("sha256-");
    }
  });

  test("pins the TLC jar scripts/formal.ts pins, by the same hash", () => {
    expect(pins.tlc.version).toBe(tlc.version);
    expect(
      Buffer.from(pins.tlc.hash.replace(/^sha256-/, ""), "base64").toString(
        "hex",
      ),
    ).toBe(tlc.sha256);
  });

  test("a workflow that sets up Node outside Nix sets up the same floor", async () => {
    for (const path of workflows) {
      const text = await Bun.file(path).text();
      for (const match of text.matchAll(/node-version:\s*"?([\d.]+)"?/g)) {
        expect(`${path}: ${match[1]}`).toBe(`${path}: ${nodeFloor}`);
      }
    }
  });
});
