/**
 * The channels operators choose (`SlackChannels.ts`): where each notice
 * goes under a choice, alerts to the growth channel when they have none;
 * which channels may be chosen, from what Slack lists (one the app is not
 * in, or Slack does not list, is refused, with why, in a sentence); and
 * the label the operator log keeps, cut to what it holds.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Schema } from "effect";
import {
  ChannelChoice,
  ChannelListing,
  ChosenChannel,
  channelIdOf,
  check,
  choiceLabel,
  ListedChannel,
  refusalWords,
  SlackChannelId,
  stopDeploysOnly,
} from "../src/domain/SlackChannels.ts";

const at = DateTime.makeUnsafe("2026-12-01T12:04:31Z");

const growth = new ChosenChannel({ id: "C0GROWTH01", name: "growth" });
const alerts = new ChosenChannel({ id: "G0ALERTS01", name: "alerts" });

const usage = new ChosenChannel({ id: "C0USAGE001", name: "usage" });
const deploys = new ChosenChannel({ id: "C0DEPLOY01", name: "dplo" });

const listing = new ChannelListing({
  channels: [
    new ListedChannel({
      id: "C0GROWTH01",
      name: "growth",
      private: false,
      member: true,
    }),
    new ListedChannel({
      id: "G0ALERTS01",
      name: "alerts",
      private: true,
      member: true,
    }),
    new ListedChannel({
      id: "C0OUTSIDE1",
      name: "random",
      private: false,
      member: false,
    }),
  ],
  complete: true,
});

describe("channelIdOf", () => {
  test("usage and alerts default to growth, deploys stay off until chosen", () => {
    const apart = new ChannelChoice({
      revision: 1,
      growth,
      alerts,
      usage,
      deploys,
      at,
      by: "op@example.com",
    });
    const together = new ChannelChoice({
      revision: 1,
      growth,
      alerts: null,
      usage: null,
      deploys: null,
      at,
      by: "op@example.com",
    });

    expect([
      channelIdOf(apart, "growth"),
      channelIdOf(apart, "alerts"),
      channelIdOf(apart, "usage"),
      channelIdOf(apart, "deploys"),
      channelIdOf(together, "usage"),
      channelIdOf(together, "deploys"),
      channelIdOf(together, "alerts"),
    ]).toEqual([
      "C0GROWTH01",
      "G0ALERTS01",
      "C0USAGE001",
      "C0DEPLOY01",
      "C0GROWTH01",
      null,
      "C0GROWTH01",
    ]);
  });
});

describe("stopDeploysOnly", () => {
  const current = new ChannelChoice({
    revision: 1,
    growth,
    alerts,
    usage,
    deploys,
    at,
    by: "op@example.com",
  });
  const stop = {
    growth: growth.id,
    alerts: alerts.id,
    usage: usage.id,
    deploys: null,
  };

  test("retains saved destinations even if the app no longer sees them", () => {
    expect(stopDeploysOnly(current, stop)).toEqual({
      _tag: "Chosen",
      growth,
      alerts,
      usage,
      deploys: null,
    });
    const defaults = new ChannelChoice({
      ...current,
      alerts: null,
      usage: null,
    });
    expect(
      stopDeploysOnly(defaults, { ...stop, alerts: null, usage: null }),
    ).toEqual({
      _tag: "Chosen",
      growth,
      alerts: null,
      usage: null,
      deploys: null,
    });
  });

  test("first saves, no-ops and changes to any audience still require Slack validation", () => {
    expect(stopDeploysOnly(null, stop)).toBeNull();
    expect(
      stopDeploysOnly(new ChannelChoice({ ...current, deploys: null }), stop),
    ).toBeNull();
    for (const change of [
      { growth: alerts.id },
      { alerts: null },
      { usage: null },
      { deploys: usage.id },
    ]) {
      expect(stopDeploysOnly(current, { ...stop, ...change })).toBeNull();
    }
  });
});

describe("check", () => {
  test("takes channels the app is in, by the names Slack lists", () => {
    expect(
      check(listing, {
        usage: null,
        deploys: null,
        growth: "C0GROWTH01",
        alerts: "G0ALERTS01",
      }),
    ).toEqual({
      _tag: "Chosen",
      growth,
      alerts,
      usage: null,
      deploys: null,
    });
    expect(
      check(listing, {
        usage: null,
        deploys: null,
        growth: "C0GROWTH01",
        alerts: null,
      }),
    ).toEqual({
      _tag: "Chosen",
      growth,
      alerts: null,
      usage: null,
      deploys: null,
    });
  });

  test("refuses a channel the app is not in, or that Slack does not list, each with why", () => {
    const refused = check(listing, {
      growth: "C0OUTSIDE1",
      alerts: "C0MISSING1",
      usage: null,
      deploys: null,
    });

    expect(refused).toEqual({
      _tag: "Refused",
      refusals: [
        {
          channel: "growth",
          id: "C0OUTSIDE1",
          reason: "not-a-member",
          name: "random",
        },
        {
          channel: "alerts",
          id: "C0MISSING1",
          reason: "not-found",
          name: null,
        },
      ],
    });
    expect(
      refused._tag === "Refused" ? refused.refusals.map(refusalWords) : [],
    ).toEqual([
      "The default channel #random does not have the app in it: invite the app to #random first (/invite @Durablehooks).",
      "The alerts channel C0MISSING1 is not one the app can see: it does not exist, is archived, or is private and the app is not in it.",
    ]);
  });

  test("refuses unlisted usage and non-member deploy channels together", () => {
    expect(
      check(listing, {
        growth: growth.id,
        alerts: null,
        usage: "C0MISSING1",
        deploys: "C0OUTSIDE1",
      }),
    ).toEqual({
      _tag: "Refused",
      refusals: [
        { channel: "usage", id: "C0MISSING1", reason: "not-found", name: null },
        {
          channel: "deploys",
          id: "C0OUTSIDE1",
          reason: "not-a-member",
          name: "random",
        },
      ],
    });
  });

  test("one refused channel refuses the choice", () => {
    expect(
      check(listing, {
        usage: null,
        deploys: null,
        growth: "C0GROWTH01",
        alerts: "C0OUTSIDE1",
      })._tag,
    ).toBe("Refused");
  });
});

describe("choiceLabel", () => {
  test("names the channels chosen, cut to what the log keeps", () => {
    expect(choiceLabel({ revision: 1, growth, alerts, usage, deploys })).toBe(
      "v1 #growth, alerts to #alerts, usage to #usage, deploys to #dplo",
    );
    expect(
      choiceLabel({
        revision: 1,
        growth,
        alerts: null,
        usage: null,
        deploys: null,
      }),
    ).toBe("v1 #growth, alerts there too, usage there too, deploys off");
    const long = new ChosenChannel({ id: "C0GROWTH01", name: "g".repeat(80) });
    const label = choiceLabel({
      revision: 1,
      growth: long,
      usage,
      deploys,
      alerts: new ChosenChannel({ id: "C0ALERTS01", name: "a".repeat(80) }),
    });
    expect(label.startsWith("v1 ")).toBe(true);
    expect(label).toHaveLength(128);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("SlackChannelId", () => {
  test("is a channel's ID, never its name", () => {
    const is = Schema.is(SlackChannelId);
    expect(["C0GROWTH01", "G0PRIVATE1"].map(is)).toEqual([true, true]);
    expect(
      ["#growth", "growth", "c0growth01", "D0DIRECT01", "C0"].map(is),
    ).toEqual([false, false, false, false, false]);
  });
});
