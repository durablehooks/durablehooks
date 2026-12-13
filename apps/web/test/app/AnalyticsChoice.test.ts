/** A rollback can write only the original preference, so it must never
 * grant referral tracking even when a newer preference already exists. */
import { expect, test } from "bun:test";
import {
  analyticsChoice,
  requestAnalyticsChoice,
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
        if (value !== "off") interrupt("grant");
      },
      removeItem(name: string) {
        stored.delete(name);
        if (name === "durablehooks.analytics.v1") interrupt("clear");
      },
    };
    const result = saveAnalyticsChoice(storage, true);
    expect(interrupted).toBe(true);
    expect(analyticsChoice((name) => storage.getItem(name))).toBe("off");
    expect(result).toBe("off");
  });
}

test("re-approval never exposes the identity blocked by a rollback refusal", () => {
  const stored = new Map<string, string>();
  const read = (name: string) => stored.get(name) ?? null;
  const old = "revoked";
  stored.set("durablehooks.analytics.v2", old);
  stored.set("durablehooks.analytics.v1", "off");
  const observed: Array<string | null> = [];
  const storage = {
    getItem: read,
    removeItem(name: string) {
      stored.delete(name);
      observed.push(analyticsChoice(read));
    },
    setItem(name: string, value: string) {
      if (value === "off") {
        stored.set(name, value);
        observed.push(analyticsChoice(read));
        return;
      }
      throw new Error("interrupted");
    },
  };
  expect(() => saveAnalyticsChoice(storage, true)).toThrow("interrupted");
  expect(observed).not.toContain(old);
  expect(analyticsChoice(read)).not.toBe(old);
  expect(analyticsChoice(read)).toBe("off");
});

test("a completed successor Allow survives the end of a concurrent Decline", () => {
  const stored = new Map<string, string>();
  let successor = "";
  const storage = {
    getItem: (name: string) => stored.get(name) ?? null,
    removeItem(name: string) {
      stored.delete(name);
    },
    setItem(name: string, value: string) {
      stored.set(name, value);
      if (name === "durablehooks.analytics.v1" && value === "off")
        successor = saveAnalyticsChoice(storage, true);
    },
  };
  saveAnalyticsChoice(storage, false);
  expect(successor).not.toBe("off");
  expect(analyticsChoice(storage.getItem)).toBe(successor);
});

test("a reader straddling re-approval cannot send with a revoked ID", () => {
  const stored = new Map<string, string>([
    ["durablehooks.analytics.v1", "off"],
    ["durablehooks.analytics.v2", "revoked"],
  ]);
  let changed = false;
  const read = (name: string) => {
    const value = stored.get(name) ?? null;
    if (!changed) {
      changed = true;
      stored.delete("durablehooks.analytics.v1");
      stored.set("durablehooks.analytics.v2", "fresh");
    }
    return value;
  };
  expect(analyticsChoice(read)).not.toBe("revoked");
  expect(analyticsChoice(read)).toBe("fresh");
});

test("a missing or rejected browser lock can only record a refusal", async () => {
  for (const manager of [
    undefined,
    { request: () => Promise.reject(new Error("denied")) },
  ]) {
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
    await expect(
      requestAnalyticsChoice(storage, true, manager),
    ).rejects.toThrow();
    expect(stored.size).toBe(0);
    stored.set("durablehooks.analytics.v2", "previous");
    await requestAnalyticsChoice(storage, false, manager);
    expect(analyticsChoice(storage.getItem)).toBe("off");
  }
});
