import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Option, Result } from "effect";
import * as Selection from "../src/Selection.ts";

const acme = new Workspace({ id: WorkspaceId.make("org_acme"), name: "Acme" });
const side = new Workspace({ id: WorkspaceId.make("org_side"), name: "Side" });

const place = (
  workspace: Workspace,
  n: number,
  name: string,
): Selection.Placed => ({
  workspace,
  environment: new Environment({
    id: EnvironmentId.make(`env_01M8F0TE5CYABT9AWXMDS4RYV${n}`),
    workspaceId: workspace.id,
    slug: EnvironmentSlug.make(`sg000000000${n}`),
    name: DisplayName.make(name),
    createdAt: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
    suspendedAt: null,
    machine: null,
    localTo: null,
  }),
});

const production = place(acme, 1, "production");
const staging = place(acme, 2, "Staging");
const twinA = place(acme, 3, "twin");
const twinB = place(side, 4, "twin");
// Named as another environment's slug: the slug wins.
const sluggish = place(side, 5, "sg0000000001");

const all = [production, staging, twinA, twinB, sluggish];

/** Which environments, by their names, for reading a case at a glance. */
const ids = (found: ReadonlyArray<Selection.Placed>) =>
  found.map((placed) => placed.environment.id);

describe("Selection.only", () => {
  test("exactly one is taken; none or several are not", () => {
    expect(Selection.only([1])).toEqual(Option.some(1));
    expect(Selection.only([])).toEqual(Option.none());
    expect(Selection.only([1, 2])).toEqual(Option.none());
  });
});

describe("Selection.named", () => {
  const cases: ReadonlyArray<
    readonly [string, string, ReadonlyArray<Selection.Placed>]
  > = [
    ["an identifier", staging.environment.id, [staging]],
    ["a slug", staging.environment.slug, [staging]],
    ["a name, in any case", "staging", [staging]],
    ["a slug before a name that reads the same", "sg0000000001", [production]],
    ["a name two share: both", "twin", [twinA, twinB]],
    ["nothing it names", "nowhere", []],
  ];
  for (const [name, word, expected] of cases) {
    test(name, () => {
      expect(ids(Selection.named(all, word))).toEqual(ids(expected));
    });
  }
});

describe("Selection.pick", () => {
  test("the one a word names", () => {
    expect(Selection.pick(all, "Staging")).toEqual(Result.succeed(staging));
  });

  test("a word naming none lists them all", () => {
    const message = Result.match(Selection.pick(all, "nowhere"), {
      onSuccess: () => "",
      onFailure: (error) => error.message,
    });
    expect(message).toStartWith("No environment is called nowhere. You have:");
    for (const placed of all) {
      expect(message).toContain(placed.environment.id);
    }
  });

  test("a name two share is not guessed: both are listed, by identifier", () => {
    const message = Result.match(Selection.pick(all, "twin"), {
      onSuccess: () => "",
      onFailure: (error) => error.message,
    });
    expect(message.split("\n")).toEqual([
      "Several environments are called twin. Name one by its identifier:",
      Selection.placedLine(twinA),
      Selection.placedLine(twinB),
    ]);
  });
});

describe("Selection.afterLogin", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      ReadonlyArray<Workspace>,
      ReadonlyArray<Selection.Placed>,
      Selection.Placed | undefined,
      Selection.AfterLogin,
    ]
  > = [
    ["no workspace: make one", [], [], undefined, { _tag: "CreateWorkspace" }],
    [
      "one workspace with nothing in it: make an environment there",
      [acme],
      [],
      undefined,
      { _tag: "CreateEnvironment", workspace: acme },
    ],
    [
      "several workspaces with nothing in them: nowhere to choose",
      [acme, side],
      [],
      undefined,
      { _tag: "Nowhere" },
    ],
    [
      "the one selected before, among several",
      [acme],
      [production, staging],
      staging,
      { _tag: "Picked", placed: staging },
    ],
    [
      "the only one",
      [acme],
      [production],
      undefined,
      { _tag: "Picked", placed: production },
    ],
    [
      "one selected before that is gone: the only one left",
      [acme],
      [production],
      staging,
      { _tag: "Picked", placed: production },
    ],
    [
      "several, none selected before: ask",
      [acme, side],
      [production, twinB],
      undefined,
      { _tag: "Ask", all: [production, twinB] },
    ],
  ];
  for (const [name, workspaces, environments, previous, expected] of cases) {
    test(name, () => {
      expect(
        Selection.afterLogin(
          workspaces,
          environments,
          previous?.environment.id,
        ),
      ).toEqual(expected);
    });
  }
});

describe("Selection.workspaceOf", () => {
  const message = (workspaces: ReadonlyArray<Workspace>) =>
    Result.match(Selection.workspaceOf(workspaces), {
      onSuccess: (id) => id,
      onFailure: (error) => error.message,
    });

  test("the only one", () => {
    expect(message([acme])).toBe(acme.id);
  });

  test("none: says to create one", () => {
    expect(message([])).toBe(
      "You are in no workspace. Create one with `dh workspaces create <name>`.",
    );
  });

  test("several: lists them, to name one", () => {
    expect(message([acme, side]).split("\n")).toEqual([
      "You are in several workspaces. Name one with --workspace:",
      "org_acme  Acme",
      "org_side  Side",
    ]);
  });
});
