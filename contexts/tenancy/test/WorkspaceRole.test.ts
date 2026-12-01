/**
 * The roles a member holds, in their order: who may invite, what they may
 * give, and how a stored value that names several, or none, is read.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import {
  highest,
  mayGive,
  mayInvite,
  type WorkspaceRole,
} from "../src/domain/WorkspaceRole.ts";

const roles: ReadonlyArray<WorkspaceRole> = ["owner", "admin", "member"];

describe("WorkspaceRole", () => {
  it.effect("an owner and an admin may invite; a member may not", () =>
    Effect.sync(() => {
      expect(roles.map(mayInvite)).toEqual([true, true, false]);
    }),
  );

  it.effect("nobody may give a role above their own", () =>
    Effect.sync(() => {
      const given = (own: WorkspaceRole) =>
        roles.filter((role) => mayGive(own, role));

      expect(given("owner")).toEqual(["owner", "admin", "member"]);
      expect(given("admin")).toEqual(["admin", "member"]);
      expect(given("member")).toEqual(["member"]);
    }),
  );

  it.effect("a stored value is read as the highest role it names", () =>
    Effect.sync(() => {
      expect(highest("owner")).toEqual(Option.some("owner"));
      expect(highest("member, admin")).toEqual(Option.some("admin"));
      expect(highest("billing,member")).toEqual(Option.some("member"));
      expect(highest("billing")).toEqual(Option.none());
      expect(highest("")).toEqual(Option.none());
    }),
  );
});
