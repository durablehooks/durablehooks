/** Environment choice on a current server and on one predating the combined read. */
import { expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Choose from "../src/Choose.ts";
import { clientFor } from "../src/Dh.ts";

const workspace = { id: WorkspaceId.make("org_acme"), name: "Acme" };
const empty = { id: WorkspaceId.make("org_empty"), name: "Empty" };
const environment = {
  id: EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2"),
  workspaceId: workspace.id,
  slug: "k3v8q2z5x7w9",
  name: "production",
  createdAt: "2026-11-28T12:00:00.000Z",
};

const choose = (status: number) => {
  const paths: string[] = [];
  const client = HttpClient.make((request) => {
    const path = new URL(request.url).pathname;
    paths.push(path);
    const response =
      path === "/v1/workspaces/places"
        ? Response.json(
            [
              { workspace, environments: [environment] },
              { workspace: empty, environments: [] },
            ],
            { status },
          )
        : Response.json(
            path === "/v1/workspaces"
              ? [workspace, empty]
              : path === "/v1/workspaces/org_acme/environments"
                ? [environment]
                : [],
          );
    return Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });
  const run = Effect.flatMap(
    clientFor("http://api.example.test", Option.none()),
    Choose.load,
  ).pipe(Effect.provideService(HttpClient.HttpClient, client));
  return { paths, run };
};

it.effect(
  "login and use load all workspaces in one request, including empty ones",
  () =>
    Effect.gen(function* () {
      const { paths, run } = choose(200);
      const { workspaces, all } = yield* run;
      expect(paths).toEqual(["/v1/workspaces/places"]);
      expect(workspaces).toEqual([workspace, empty]);
      expect(all.map((p) => [p.workspace.id, p.environment.id])).toEqual([
        [workspace.id, environment.id],
      ]);
    }),
);

it.effect(
  "only a missing endpoint falls back to the older directory calls",
  () =>
    Effect.gen(function* () {
      const { workspaces, all } = yield* choose(404).run;
      expect(workspaces).toEqual([workspace, empty]);
      expect(all.map((p) => [p.workspace.id, p.environment.id])).toEqual([
        [workspace.id, environment.id],
      ]);
      const broken = choose(500);
      yield* Effect.flip(broken.run);
      expect(broken.paths).toEqual(["/v1/workspaces/places"]);
    }),
);
