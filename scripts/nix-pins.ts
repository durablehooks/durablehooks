/**
 * `bun run nix:pins`: writes `nix/pins.json`, what `flake.nix` fetches
 * that nixpkgs does not have, each by its hash.
 *
 * Three tools are pinned outside nixpkgs, because the exact build matters
 * and nixpkgs has a different one:
 *
 * - Bun: the canary `package.json` names (`packageManager`). Canaries are
 *   published to npm, a package per platform (`@oven/bun-<platform>`),
 *   so each is fetched from the registry with the integrity it publishes.
 * - Node: the oldest `dh` runs on (`nodeFloor`), for `apps/cli/test/Node.test.ts`,
 *   the official build with the SHA-256 nodejs.org publishes.
 * - TLC: the jar `scripts/formal.ts` pins, with its hash.
 *
 * Each is read from where the repository already says it, so the file is
 * only ever a consequence: run this after changing `packageManager`, the
 * floor or TLC, and commit what it writes. `scripts/test/nix-pins.test.ts`
 * fails when the file and its sources part.
 */
import { tlc } from "./formal.ts";

/** The oldest Node `dh` runs on, which the CI jobs that need Node use too. */
export const nodeFloor = "22.18.0";

/** The systems the flake serves, and each one's name at npm and at nodejs.org. */
export const systems = {
  "aarch64-darwin": { bun: "darwin-aarch64", node: "darwin-arm64" },
  "x86_64-darwin": { bun: "darwin-x64", node: "darwin-x64" },
  "x86_64-linux": { bun: "linux-x64", node: "linux-x64" },
  "aarch64-linux": { bun: "linux-aarch64", node: "linux-arm64" },
} as const;

export type System = keyof typeof systems;

type Fetched = { readonly url: string; readonly hash: string };

export type Pins = {
  readonly bun: {
    readonly version: string;
    readonly systems: Record<System, Fetched>;
  };
  readonly node: {
    readonly version: string;
    readonly systems: Record<System, Fetched>;
  };
  readonly tlc: { readonly version: string } & Fetched;
};

const root = `${import.meta.dir}/..`;

export const pinsPath = `${root}/nix/pins.json`;

/** The Bun build `package.json` pins. */
export const pinnedBun = async (): Promise<string> => {
  const manifest = (await Bun.file(`${root}/package.json`).json()) as {
    packageManager: string;
  };
  return manifest.packageManager.replace(/^bun@/, "");
};

const bunFor = async (version: string, platform: string): Promise<Fetched> => {
  const name = `@oven/bun-${platform}`;
  const response = await fetch(`https://registry.npmjs.org/${name}/${version}`);
  if (!response.ok) {
    throw new Error(
      `${name}@${version}: the registry answered ${response.status}`,
    );
  }
  const { dist } = (await response.json()) as {
    dist: { tarball: string; integrity: string };
  };
  return { url: dist.tarball, hash: dist.integrity };
};

const nodeSums = async (version: string): Promise<Map<string, string>> => {
  const url = `https://nodejs.org/dist/v${version}/SHASUMS256.txt`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const text = await response.text();
  return new Map(
    text
      .trim()
      .split("\n")
      .map((line) => {
        const [sum, file] = line.split(/\s+/);
        return [file!, sum!] as const;
      }),
  );
};

/** SRI form of a hex SHA-256, which `fetchurl`'s `hash` takes. */
const sri = (hex: string): string =>
  `sha256-${Buffer.from(hex, "hex").toString("base64")}`;

const write = async (): Promise<Pins> => {
  const bunVersion = await pinnedBun();
  const sums = await nodeSums(nodeFloor);
  const entries = Object.entries(systems) as Array<
    [System, (typeof systems)[System]]
  >;
  const bun = Object.fromEntries(
    await Promise.all(
      entries.map(async ([system, names]) => [
        system,
        await bunFor(bunVersion, names.bun),
      ]),
    ),
  ) as Record<System, Fetched>;
  const node = Object.fromEntries(
    entries.map(([system, names]) => {
      const file = `node-v${nodeFloor}-${names.node}.tar.xz`;
      const sum = sums.get(file);
      if (sum === undefined) throw new Error(`no SHA-256 for ${file}`);
      return [
        system,
        {
          url: `https://nodejs.org/dist/v${nodeFloor}/${file}`,
          hash: sri(sum),
        },
      ];
    }),
  ) as Record<System, Fetched>;
  return {
    bun: { version: bunVersion, systems: bun },
    node: { version: nodeFloor, systems: node },
    tlc: {
      version: tlc.version,
      url: `https://github.com/tlaplus/tlaplus/releases/download/${tlc.version}/tla2tools.jar`,
      hash: sri(tlc.sha256),
    },
  };
};

if (import.meta.main) {
  const pins = await write();
  await Bun.write(pinsPath, `${JSON.stringify(pins, null, 2)}\n`);
  console.log(
    `nix/pins.json: bun ${pins.bun.version}, node ${pins.node.version}, tlc ${pins.tlc.version}`,
  );
}
