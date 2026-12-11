# The toolchain, the same on every machine and in CI: `nix develop` (or
# direnv's `use flake`, `.envrc`) gives a shell with exactly the Bun,
# Node and Java this repository is checked with, and TLC.
#
# It pins tools, not dependencies: `bun.lock` already pins the npm graph,
# and workerd comes from it as Alchemy expects, so `bun install` runs in
# the shell as it does anywhere. What nixpkgs does not have in the exact
# build (the Bun canary `packageManager` names, the oldest Node `dh` runs
# on, the TLC jar `scripts/formal.ts` pins) is fetched by hash from
# `nix/pins.json`, which `bun run nix:pins` writes from those sources.
#
# `checks.<system>.formal` is `bun run formal` as a derivation: it reads
# only `formal/` and `scripts/formal.ts`, so its result is addressed by
# them and by the tools above, and CI skips it when a run with the same
# inputs has passed (`.github/actions/formal`).
{
  description = "Durablehooks: the toolchain it is built and checked with";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      pins = builtins.fromJSON (builtins.readFile ./nix/pins.json);
      systems = builtins.attrNames pins.bun.systems;
      forEachSystem = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forEachSystem (
        pkgs:
        let
          inherit (pkgs) lib stdenv stdenvNoCC;
          system = stdenv.hostPlatform.system;
          # The official builds link against a usual Linux's libraries;
          # on Linux they are pointed at Nix's, so they run on NixOS too.
          # Nothing is compiled, so no compiler: `stdenvNoCC`, which keeps
          # a compiler out of what CI fetches.
          linuxFixups = {
            nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [ pkgs.autoPatchelfHook ];
            buildInputs = lib.optionals stdenv.hostPlatform.isLinux [ stdenv.cc.cc.lib ];
          };
        in
        {
          bun = stdenvNoCC.mkDerivation (
            linuxFixups
            // {
              pname = "bun";
              version = pins.bun.version;
              src = pkgs.fetchurl pins.bun.systems.${system};
              sourceRoot = "package";
              dontConfigure = true;
              dontBuild = true;
              # Bun's binary carries its own code after the ELF/Mach-O
              # sections; stripping it breaks it.
              dontStrip = true;
              installPhase = ''
                install -Dm755 bin/bun $out/bin/bun
                ln -s bun $out/bin/bunx
              '';
            }
          );

          node = stdenvNoCC.mkDerivation (
            linuxFixups
            // {
              pname = "nodejs";
              version = pins.node.version;
              src = pkgs.fetchurl pins.node.systems.${system};
              dontConfigure = true;
              dontBuild = true;
              dontStrip = true;
              # Only `node` itself is a binary; the hook would read every
              # file under `lib/node_modules` for nothing.
              dontAutoPatchelf = true;
              postFixup = lib.optionalString stdenv.hostPlatform.isLinux "autoPatchelf $out/bin";
              installPhase = ''
                mkdir -p $out
                cp -R bin include lib share $out/
              '';
            }
          );

          # Headless: TLC draws nothing, and a full JDK brings X11, ALSA
          # and fonts along.
          jdk = pkgs.jdk21_headless;

          tla2tools = pkgs.fetchurl {
            inherit (pins.tlc) url hash;
            name = "tla2tools-${pins.tlc.version}.jar";
          };
        }
      );

      devShells = forEachSystem (
        pkgs:
        let
          tools = self.packages.${pkgs.stdenv.hostPlatform.system};
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              tools.bun
              tools.node
              tools.jdk
              pkgs.jq
            ];
            DURABLEHOOKS_TLA2TOOLS = tools.tla2tools;
            # Node is always here, so `dh` on Node fails rather than skips,
            # as in CI (apps/cli/test/Node.test.ts).
            DURABLEHOOKS_REQUIRE_NODE = "1";
          };
        }
      );

      checks = forEachSystem (
        pkgs:
        let
          tools = self.packages.${pkgs.stdenv.hostPlatform.system};
          fs = pkgs.lib.fileset;
        in
        {
          formal =
            pkgs.runCommand "durablehooks-formal"
              {
                src = fs.toSource {
                  root = ./.;
                  fileset = fs.unions [
                    ./formal
                    ./scripts/formal.ts
                  ];
                };
                nativeBuildInputs = [
                  tools.bun
                  tools.jdk
                ];
                DURABLEHOOKS_TLA2TOOLS = tools.tla2tools;
              }
              ''
                set -o pipefail
                cp -R $src work
                chmod -R u+w work
                cd work
                export HOME=$TMPDIR
                bun scripts/formal.ts 2>&1 | tee $out
              '';
        }
      );

      formatter = forEachSystem (pkgs: pkgs.nixfmt-rfc-style);
    };
}
