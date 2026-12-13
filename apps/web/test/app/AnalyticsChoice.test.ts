/** A rollback can write only the original preference, so it must never
 * grant referral tracking even when a newer preference already exists. */
import { expect, test } from "bun:test";
import {
  analyticsChoice,
  saveAnalyticsChoice,
} from "../../src/AnalyticsChoice.ts";

const preferences = () => {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => {
      stored.set(name, value);
    },
    removeItem: (name: string) => {
      stored.delete(name);
    },
  };
  return {
    read: () => analyticsChoice(storage.getItem),
    choose: (enabled: boolean) => saveAnalyticsChoice(storage, enabled),
    legacy: (value: string) =>
      storage.setItem("durablehooks.analytics.v1", value),
    legacyId: () => storage.getItem("durablehooks.analytics.v1"),
  };
};

test("previous analytics grants require fresh consent but refusals persist", () => {
  const { read, choose, legacy, legacyId } = preferences();
  expect(read()).toBeNull();
  legacy("previous-browser");
  expect(read()).toBeNull();
  legacy("off");
  expect(read()).toBe("off");
  const id = choose(true);
  expect(id).not.toBe("previous-browser");
  expect(read()).toBe(id);
  expect(legacyId()).toBeNull();
  // Reads keep the identity. An explicit new approval starts a fresh one.
  expect(read()).toBe(id);
  const renewed = choose(true);
  expect(renewed).not.toBe(id);
  expect(read()).toBe(renewed);
  expect(
    analyticsChoice(() => {
      throw new Error("storage disabled");
    }),
  ).toBe("off");
});

for (const decline of ["current", "legacy"]) {
  test(
    "a stale Allow cannot restore referral consent after a " +
      decline +
      " decline",
    () => {
      const { read, choose, legacy } = preferences();
      const id = choose(true);
      if (decline === "current") choose(false);
      else legacy("off");
      expect(read()).toBe("off");
      legacy(id);
      expect(read()).toBeNull();
      const fresh = choose(true);
      expect(fresh).not.toBe(id);
      expect(read()).toBe(fresh);
    },
  );
}

for (const phase of ["read", "grant", "clear"]) {
  test("a legacy refusal during " + phase + " survives Allow", () => {
    const stored = new Map<string, string>();
    const decline = () => stored.set("durablehooks.analytics.v1", "off");
    let interrupted = false;
    const interrupt = (step: string) => {
      if (step === phase && !interrupted) {
        interrupted = true;
        decline();
      }
    };
    const storage = {
      getItem(name: string) {
        const value = stored.get(name) ?? null;
        interrupt("read");
        return value;
      },
      setItem(name: string, value: string) {
        stored.set(name, value);
        interrupt("grant");
      },
      removeItem(name: string) {
        stored.delete(name);
        interrupt("clear");
      },
    };
    const result = saveAnalyticsChoice(storage, true);
    expect(interrupted).toBe(true);
    expect(analyticsChoice((name) => storage.getItem(name))).toBe("off");
    expect(result).toBe("off");
  });
}
