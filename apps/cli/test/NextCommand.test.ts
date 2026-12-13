/** Copied directions must keep the environment, even in an active dev project. */
import { expect, test } from "bun:test";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Option } from "effect";
import { forEnvironment } from "../src/NextCommand.ts";

const sandbox = EnvironmentId.make("env_01M8F9MCJBW473FFFN7ETJA5S0");

test("hosted trigger examples bypass local projects, but --local stands alone", () => {
  const hosted = forEnvironment(sandbox, {
    local: false,
    apiUrl: Option.none(),
  });
  expect(hosted.setSecret("stripe")).toBe(
    `dh secrets set stripe -e ${sandbox}`,
  );
  expect(hosted.trigger).toBe(`-e ${sandbox} --hosted`);
  expect(hosted.setSecret("not a name")).toBeUndefined();
  expect(hosted.loadDestination("dest;echo")).toBeUndefined();
  expect(hosted.loadDestination("my-app")).toBe(
    `export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination my-app -e ${sandbox})"`,
  );
  const stack = forEnvironment(sandbox, { local: true, apiUrl: Option.none() });
  expect(stack.trigger).toBe(`-e ${sandbox} --local`);
  const custom = forEnvironment(sandbox, {
    local: false,
    apiUrl: Option.some("http://[::1]:4822"),
  });
  expect(custom.trigger).toBe(
    `-e ${sandbox} --api-url 'http://[::1]:4822' --hosted`,
  );
});

test("an API override with credentials, a path or shell syntax never becomes a command", () => {
  for (const url of [
    "https://name:secret@example.test",
    "https://example.test/private",
    "https://example.test?key=private",
    "https://example.test;echo",
    "https://example.test\nextra",
  ]) {
    const next = forEnvironment(sandbox, {
      local: false,
      apiUrl: Option.some(url),
    });
    expect(next.setSecret("billing")).toBeUndefined();
    expect(next.loadDestination("app")).toBeUndefined();
    expect(next.trigger).toBeUndefined();
    expect(next.target).toBeUndefined();
    expect(next.manual).toContain(sandbox);
    expect(next.manual).not.toContain(url);
  }
});

test("reading a replay's result keeps its environment and API, and an unsafe API is described, not typed", () => {
  const delivery = DeliveryId.make("dlv_01M8F9MCJBW473FFFN7ETJA5S0");
  const request = RequestId.make("req_01M8F9MCJBW473FFFN7ETJA5S0");
  const stack = forEnvironment(sandbox, { local: true, apiUrl: Option.none() });
  expect(stack.deliveryGet(delivery)).toBe(
    `dh deliveries get ${delivery} -e ${sandbox} --local`,
  );
  expect(stack.requestDeliveries(request)).toBe(
    `dh requests deliveries ${request} -e ${sandbox} --local`,
  );
  const hosted = forEnvironment(sandbox, {
    local: false,
    apiUrl: Option.none(),
  });
  // A replay checks where it was made: no --hosted, which only trigger takes.
  expect(hosted.deliveryGet(delivery)).toBe(
    `dh deliveries get ${delivery} -e ${sandbox}`,
  );
  const unsafe = forEnvironment(sandbox, {
    local: false,
    apiUrl: Option.some("https://name:secret@example.test"),
  });
  expect(unsafe.deliveryGet(delivery)).toBe(
    `dh deliveries get ${delivery}, on the same API in environment ${sandbox}`,
  );
  expect(unsafe.deliveryGet(delivery)).not.toContain("secret");
  // A failed listener delivery's replay goes where it was listened to.
  expect(stack.deliveryReplay(delivery)).toBe(
    `dh deliveries replay ${delivery} -e ${sandbox} --local`,
  );
  expect(hosted.deliveryReplay(delivery)).toBe(
    `dh deliveries replay ${delivery} -e ${sandbox}`,
  );
  expect(unsafe.deliveryReplay(delivery)).toBe(
    `dh deliveries replay ${delivery}, on the same API in environment ${sandbox}`,
  );
});
