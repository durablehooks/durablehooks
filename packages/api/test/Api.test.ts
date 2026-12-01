/**
 * Every endpoint of the API is behind `Authentication`, but the one that
 * says how this deployment signs people in, which is read before anyone
 * has.
 *
 * `HttpApi.middleware` covers only the groups added before it, so a group
 * added below `.middleware(Authentication)` would be served to anyone,
 * and nothing else would fail: its handlers would simply never be asked
 * who is calling. This walks the definition as the server builds it.
 */
import { describe, expect, test } from "bun:test";
import { HttpApi } from "effect/http-api";
import { Api, Authentication } from "../src/Api.ts";

const endpoints = () => {
  const found: Array<{ readonly name: string; readonly guarded: boolean }> = [];
  HttpApi.reflect(Api, {
    onGroup: () => {},
    onEndpoint: ({ group, endpoint, middleware }) => {
      found.push({
        name: `${group.identifier}.${endpoint.identifier}`,
        guarded: new Set<unknown>(middleware).has(Authentication),
      });
    },
  });
  return found;
};

describe("Api", () => {
  test("is walked whole, from the first group to the last", () => {
    const names = endpoints().map((endpoint) => endpoint.name);
    expect(names).toContain("session.whoami");
    expect(names).toContain("relay.presence");
    expect(names).toContain("savedViews.remove");
  });

  test("puts every endpoint behind Authentication but how to sign in", () => {
    expect(
      endpoints()
        .filter((endpoint) => !endpoint.guarded)
        .map((endpoint) => endpoint.name),
    ).toEqual(["signIn.methods"]);
  });
});
