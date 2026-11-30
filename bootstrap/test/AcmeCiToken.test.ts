/**
 * The token Acme's CI deploys with: groups Cloudflare knows, each granted
 * on the one account and nowhere else, and none the service's own token has
 * that Acme does not need.
 */
import { describe, expect, test } from "bun:test";
import { PERMISSION_GROUPS_BY_NAME } from "@alchemy.run/cloudflare/ApiToken/PermissionGroups";
import { acmeCiPermissions, acmeCiPolicies } from "../src/AcmeCiToken.ts";
import { ciDeployPermissions } from "../src/CiDeployToken.ts";

const accountId = "0123456789abcdef0123456789abcdef";

describe("Acme's CI token", () => {
  test("names each permission once, from Cloudflare's catalog", () => {
    expect(new Set(acmeCiPermissions).size).toBe(acmeCiPermissions.length);
    for (const name of acmeCiPermissions) {
      expect(PERMISSION_GROUPS_BY_NAME[name]?.name).toBe(name);
    }
  });

  test("names only groups an account policy can grant", () => {
    for (const name of acmeCiPermissions) {
      expect(PERMISSION_GROUPS_BY_NAME[name].scopes).toContain(
        "com.cloudflare.api.account",
      );
    }
  });

  test("grants them on the one account, and nothing else", () => {
    expect(acmeCiPolicies(accountId)).toEqual([
      {
        effect: "allow",
        permissionGroups: [...acmeCiPermissions],
        resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
      },
    ]);
  });

  test("asks for nothing the service's own token does not have", () => {
    const service: ReadonlyArray<string> = ciDeployPermissions;
    for (const name of acmeCiPermissions) {
      expect(service).toContain(name);
    }
    // Acme has no queue.
    expect(acmeCiPermissions).not.toContain("Queues Write");
  });
});
