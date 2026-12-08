/**
 * CI's token: groups Cloudflare knows, the account's granted on the one
 * account and the zone's on the one zone, and nowhere else.
 */
import { describe, expect, test } from "bun:test";
import { PERMISSION_GROUPS_BY_NAME } from "@alchemy.run/cloudflare/ApiToken/PermissionGroups";
import {
  ciDeployPermissions,
  ciDeployPolicies,
  ciDeployZonePermissions,
} from "../src/CiDeployToken.ts";

const accountId = "0123456789abcdef0123456789abcdef";
const zoneId = "fedcba9876543210fedcba9876543210";

describe("CI's deploy token", () => {
  test("names each permission once, from Cloudflare's catalog", () => {
    const all = [...ciDeployPermissions, ...ciDeployZonePermissions];
    expect(new Set(all).size).toBe(all.length);
    for (const name of all) {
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

  test("names only groups a zone policy can grant on the zone's", () => {
    for (const name of ciDeployZonePermissions) {
      expect(PERMISSION_GROUPS_BY_NAME[name].scopes).toContain(
        "com.cloudflare.api.account.zone",
      );
    }
  });

  test("grants them on the one account and the one zone, and nothing else", () => {
    expect(ciDeployPolicies(accountId, zoneId)).toEqual([
      {
        effect: "allow",
        permissionGroups: [...ciDeployPermissions],
        resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
      },
      {
        effect: "allow",
        permissionGroups: [...ciDeployZonePermissions],
        resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" },
      },
    ]);
  });
});
