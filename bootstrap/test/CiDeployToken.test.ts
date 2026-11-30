/**
 * CI's token: groups Cloudflare knows, each granted on the one account and
 * nowhere else.
 */
import { describe, expect, test } from "bun:test";
import { PERMISSION_GROUPS_BY_NAME } from "@alchemy.run/cloudflare/ApiToken/PermissionGroups";
import { ciDeployPermissions, ciDeployPolicies } from "../src/CiDeployToken.ts";

const accountId = "0123456789abcdef0123456789abcdef";

describe("CI's deploy token", () => {
  test("names each permission once, from Cloudflare's catalog", () => {
    expect(new Set(ciDeployPermissions).size).toBe(ciDeployPermissions.length);
    for (const name of ciDeployPermissions) {
      expect(PERMISSION_GROUPS_BY_NAME[name]?.name).toBe(name);
    }
  });

  test("names only groups an account policy can grant", () => {
    for (const name of ciDeployPermissions) {
      expect(PERMISSION_GROUPS_BY_NAME[name].scopes).toContain(
        "com.cloudflare.api.account",
      );
    }
  });

  test("grants them on the one account, and nothing else", () => {
    expect(ciDeployPolicies(accountId)).toEqual([
      {
        effect: "allow",
        permissionGroups: [...ciDeployPermissions],
        resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
      },
    ]);
  });
});
