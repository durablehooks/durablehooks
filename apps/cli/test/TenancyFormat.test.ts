import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { IssuedApiKey } from "@durablehooks/tenancy/application/ApiKeys";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { Member } from "@durablehooks/tenancy/domain/Member";
import {
  Anyone,
  KeyHolder,
  SignedInUser,
} from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Redacted } from "effect";
import * as TenancyFormat from "../src/TenancyFormat.ts";

const at = DateTime.makeUnsafe("2026-11-28T12:00:00Z");
const later = DateTime.makeUnsafe("2026-11-28T13:30:00Z");
const environmentId = EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2");
const keyId = ApiKeyId.make("key_01M8F0TE5CYABT9AWXMDS4RYV2");
const workspace = new Workspace({
  id: WorkspaceId.make("org_acme"),
  name: "Acme",
});
const environment = new Environment({
  id: environmentId,
  workspaceId: workspace.id,
  slug: EnvironmentSlug.make("k3v8q2z5x7w9"),
  name: DisplayName.make("staging"),
  createdAt: at,
  suspendedAt: null,
  machine: null,
  localTo: null,
});
const key = (overrides: Partial<ApiKey> = {}) =>
  new ApiKey({
    id: keyId,
    environmentId,
    name: DisplayName.make("deploy"),
    hint: "dh_abcd",
    createdAt: at,
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  });

describe("TenancyFormat", () => {
  test("a workspace, a member and an environment on a line each", () => {
    expect(TenancyFormat.workspaceLine(workspace)).toBe("org_acme  Acme");
    expect(
      TenancyFormat.memberLine(
        new Member({
          userId: UserId.make("user_1"),
          name: "Mara",
          email: "mara@example.com",
          role: "owner",
          joinedAt: at,
        }),
      ),
    ).toBe("owner   mara@example.com  Mara");
    expect(TenancyFormat.environmentLine(environment)).toBe(
      `${environmentId}  /in/k3v8q2z5x7w9  staging`,
    );
    expect(TenancyFormat.environmentLabel(environment)).toBe(
      `staging (${environmentId})`,
    );
  });

  test("an environment a machine has listened to says which, by name only", () => {
    const linked = new Environment({
      ...environment,
      machine: new LinkedMachine({
        name: "Mara's MacBook",
        connectedAt: later,
      }),
    });
    expect(TenancyFormat.environmentLine(linked)).toBe(
      `${environmentId}  /in/k3v8q2z5x7w9  staging  linked from Mara's MacBook`,
    );
  });

  test("a machine's name is printed without its control characters", () => {
    const linked = new Environment({
      ...environment,
      machine: new LinkedMachine({
        // A newline would forge a row of the list, an escape rewrite it.
        name: "mine\nenv_x  /in/y  production\u001B[2J",
        connectedAt: later,
      }),
    });
    const line = TenancyFormat.environmentLine(linked);
    expect(line).toBe(
      `${environmentId}  /in/k3v8q2z5x7w9  staging  linked from mine\uFFFDenv_x  /in/y  production\uFFFD[2J`,
    );
    expect(line.split("\n")).toHaveLength(1);
  });

  test("a new environment says how to select it, by slug", () => {
    const text = TenancyFormat.environmentCreated(environment);
    expect(text).toStartWith("Created staging\n");
    expect(text).toContain(`  identifier  ${environmentId}`);
    expect(text).toContain("  send to     /in/k3v8q2z5x7w9/<source>");
    expect(text).toEndWith("  dh use k3v8q2z5x7w9");
  });

  test("the environment in use, with the whole address to send to", () => {
    expect(
      TenancyFormat.inUse({
        workspace,
        environment,
        ingest: "https://in.example.com/in/k3v8q2z5x7w9",
      }).split("\n"),
    ).toEqual([
      "  workspace    Acme",
      `  environment  staging (${environmentId})`,
      "  send to      https://in.example.com/in/k3v8q2z5x7w9/<source>",
    ]);
  });

  test("a key's line shows its hint and state, never its secret", () => {
    expect(TenancyFormat.keyLine(key())).toBe(
      `${keyId}  dh_abcd…  deploy  never used`,
    );
    expect(TenancyFormat.keyLine(key({ lastUsedAt: later }))).toEndWith(
      "last used 2026-11-28T13:30:00.000Z",
    );
    // Revoked says so, whenever it was last used.
    expect(
      TenancyFormat.keyLine(key({ lastUsedAt: at, revokedAt: later })),
    ).toEndWith("revoked 2026-11-28T13:30:00.000Z");
  });

  test("an issued key prints its secret once, ready to export", () => {
    const secret = "dh_abcd_the-whole-secret";
    const lines = TenancyFormat.keyIssued(
      new IssuedApiKey({ key: key(), secret: Redacted.make(secret) }),
    ).split("\n");
    expect(lines).toEqual([
      `Created deploy (${keyId})`,
      "",
      `  ${secret}`,
      "",
      "This is the only time the secret is shown. Give it to a program as:",
      `  export DURABLEHOOKS_API_KEY=${secret}`,
      `  export DURABLEHOOKS_ENVIRONMENT=${environmentId}`,
    ]);
  });

  test("each kind of principal", () => {
    expect(TenancyFormat.principal(new Anyone({}))).toBe(
      "Sign-in is off on this stack: every request may do everything.",
    );
    expect(
      TenancyFormat.principal(
        new SignedInUser({ userId: UserId.make("user_1") }),
      ),
    ).toBe("Signed in as user user_1.");
    expect(
      TenancyFormat.principal(new KeyHolder({ keyId, environmentId })),
    ).toBe(`API key ${keyId}, for environment ${environmentId}.`);
  });
});
