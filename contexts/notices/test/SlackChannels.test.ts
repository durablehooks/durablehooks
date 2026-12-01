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
} from "../src/domain/SlackChannels.ts";

const at = DateTime.makeUnsafe("2026-12-01T12:04:31Z");

const growth = new ChosenChannel({ id: "C0GROWTH01", name: "growth" });
const alerts = new ChosenChannel({ id: "G0ALERTS01", name: "alerts" });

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
  test("each channel goes to its own; alerts to growth's when they have none", () => {
    const apart = new ChannelChoice({
      growth,
      alerts,
      at,
      by: "op@example.com",
    });
    const together = new ChannelChoice({
      growth,
      alerts: null,
      at,
      by: "op@example.com",
    });

    expect([
      channelIdOf(apart, "growth"),
      channelIdOf(apart, "alerts"),
      channelIdOf(together, "alerts"),
    ]).toEqual(["C0GROWTH01", "G0ALERTS01", "C0GROWTH01"]);
  });
});

describe("check", () => {
  test("takes channels the app is in, by the names Slack lists", () => {
    expect(
      check(listing, { growth: "C0GROWTH01", alerts: "G0ALERTS01" }),
    ).toEqual({
      _tag: "Chosen",
      growth,
      alerts,
    });
    expect(check(listing, { growth: "C0GROWTH01", alerts: null })).toEqual({
      _tag: "Chosen",
      growth,
      alerts: null,
    });
  });

  test("refuses a channel the app is not in, or that Slack does not list, each with why", () => {
    const refused = check(listing, {
      growth: "C0OUTSIDE1",
      alerts: "C0MISSING1",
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
      "The growth channel #random does not have the app in it: invite the app to #random first (/invite @Durablehooks).",
      "The alerts channel C0MISSING1 is not one the app can see: it does not exist, is archived, or is private and the app is not in it.",
    ]);
  });

  test("one refused channel refuses the choice", () => {
    expect(
      check(listing, { growth: "C0GROWTH01", alerts: "C0OUTSIDE1" })._tag,
    ).toBe("Refused");
  });
});

describe("choiceLabel", () => {
  test("names the channels chosen, cut to what the log keeps", () => {
    expect(choiceLabel({ growth, alerts })).toBe("#growth, alerts to #alerts");
    expect(choiceLabel({ growth, alerts: null })).toBe(
      "#growth, alerts there too",
    );
    const long = new ChosenChannel({ id: "C0GROWTH01", name: "g".repeat(80) });
    const label = choiceLabel({
      growth: long,
      alerts: new ChosenChannel({ id: "C0ALERTS01", name: "a".repeat(80) }),
    });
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
