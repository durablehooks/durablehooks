import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import * as Format from "../../src/lib/format.ts";
import * as Since from "../../src/app/domain/Since.ts";

const at = (text: string) => DateTime.makeUnsafe(text);

describe("Format", () => {
  test("counts are grouped, and shortened where space is tight", () => {
    expect(Format.count(12_482)).toBe("12,482");
    expect(Format.compact(318)).toBe("318");
    expect(Format.compact(12_449)).toBe("12.4k");
    expect(Format.compact(1_240_000)).toBe("1.2M");
  });

  test("a count that stopped at its cap says there are more", () => {
    expect(Format.capped({ count: 37, more: false })).toBe("37");
    expect(Format.capped({ count: 100, more: false })).toBe("100");
    expect(Format.capped({ count: 100, more: true })).toBe("100+");
  });

  test("sizes and durations take the unit that fits", () => {
    expect(Format.bytes(640)).toBe("640 B");
    expect(Format.bytes(1229)).toBe("1.2 KB");
    expect(Format.bytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(Format.duration(61)).toBe("61 ms");
    expect(Format.duration(30_000)).toBe("30.0 s");
  });

  test("a database's size is said in the decimal units its limit is", () => {
    expect(Format.storage(640)).toBe("640 B");
    expect(Format.storage(48_200_000)).toBe("48.2 MB");
    expect(Format.storage(8_600_000_000)).toBe("8.6 GB");
    expect(Format.storage(10_000_000_000)).toBe("10 GB");
    expect(Format.storage(9_960_000_000)).toBe("10 GB");
    expect(Format.storage(512_300_000)).toBe("512 MB");
  });

  test("a change against nothing is not a number", () => {
    expect(Format.change(150, 100)).toBe("+50.0%");
    expect(Format.change(0, 100)).toBe("-100.0%");
    expect(Format.change(5, 0)).toBeNull();
  });

  test("a wait takes the unit a person would say it in, never under a second", () => {
    expect(Format.span(200)).toBe("1 s");
    expect(Format.span(30_400)).toBe("30 s");
    expect(Format.span(59_600)).toBe("1 min");
    expect(Format.span(4 * 60_000 + 10_000)).toBe("4 min");
    expect(Format.span(2 * 3_600_000)).toBe("2 h");
    expect(Format.span(3 * 86_400_000)).toBe("3 d");
    expect(
      Format.between(at("2026-11-27T12:00:00Z"), at("2026-11-27T12:10:00Z")),
    ).toBe("10 min");
  });

  test("a share is never rounded up to all of it", () => {
    expect(Format.percent(13_904, 13_944)).toBe("99.7%");
    expect(Format.percent(9_999, 10_000)).toBe("99.9%");
    expect(Format.percent(5, 5)).toBe("100%");
    expect(Format.percent(0, 0)).toBe("0%");
  });

  test("a change is compared with what came before, when anything did", () => {
    expect(Format.change(1081, 1000)).toBe("+8.1%");
    expect(Format.change(880, 1000)).toBe("-12.0%");
    expect(Format.change(5, 0)).toBeNull();
  });

  test("moments are written in UTC", () => {
    const time = at("2026-11-27T08:55:08.400Z");

    expect(Format.moment(time)).toBe("27 Nov, 08:55:08 UTC");
    expect(Format.day(time)).toBe("27 Nov 2026");
    expect(Format.clock(time)).toBe("08:55:08");
    expect(Format.hour(time)).toBe("08:55");
  });

  test("how long ago takes the largest unit that has passed", () => {
    const now = at("2026-11-27T12:00:00Z");

    expect(Format.ago(now, at("2026-11-27T11:59:58Z"))).toBe("just now");
    expect(Format.ago(now, at("2026-11-27T11:59:19Z"))).toBe("41s ago");
    expect(Format.ago(now, at("2026-11-27T11:57:00Z"))).toBe("3m ago");
    expect(Format.ago(now, at("2026-11-27T10:00:00Z"))).toBe("2h ago");
    expect(Format.ago(now, at("2026-11-22T12:00:00Z"))).toBe("5d ago");
    expect(Format.ago(now, at("2026-09-03T12:00:00Z"))).toBe("3 Sep 2026");
    // A clock a moment behind the server's must not say "-1s ago".
    expect(Format.ago(now, at("2026-11-27T12:00:02Z"))).toBe("just now");
  });

  test("an identifier is cut in the middle, where it says least", () => {
    expect(Format.shortId("req_01M8E3EC4TV8ZV9Y0EM9DK429G")).toBe(
      "req_01M8E3EC4T…429G",
    );
    expect(Format.shortId("local")).toBe("local");
  });

  test("a status has HTTP's words for it, when HTTP has any", () => {
    expect(Format.reason(503)).toBe("Service Unavailable");
    expect(Format.reason(799)).toBe("");
  });

  test("a person without a picture is their initials", () => {
    expect(Format.initials("Mara Lindqvist")).toBe("ML");
    expect(Format.initials("  tomás  ")).toBe("T");
    expect(Format.initials("Ana María de la Cruz")).toBe("AM");
  });
});

describe("Since", () => {
  test("a span starts that long before now, and `all` has no start", () => {
    const now = at("2026-11-27T12:00:00Z");

    expect(Since.start("1h", now)).toEqual(at("2026-11-27T11:00:00Z"));
    expect(Since.start("7d", now)).toEqual(at("2026-11-20T12:00:00Z"));
    expect(Since.start("all", now)).toBeUndefined();
  });
});
