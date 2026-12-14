/** The guide and automation must leave the other product usable at a limit. */
import { expect, test } from "bun:test";
import * as Trial from "../src/Sandbox.ts";

test("a suggested sandbox action always has budget", () => {
  const start = Trial.initial(3600);
  expect(Trial.next(start)).toBe("receive");
  expect(Trial.next({ ...start, receive: Trial.limit })).toBe("send");
  expect(Trial.next({ ...start, send: Trial.limit })).toBe("receive");
  expect(
    Trial.next({ ...start, send: Trial.limit, receive: Trial.limit }),
  ).toBe("status");
  expect(Trial.next({ ...start, revision: Trial.maxChanges })).toBe("status");
});
