/**
 * The tooltips a screen drops in: an ⓘ beside a label, a badge with a
 * tooltip of its own, and the keys a list answers to. Each is a button
 * with a name, its words its description, and keeps whether it is open to
 * itself: hover and focus ask the kit, a press opens it too.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Tooltip, TooltipEvents } from "@effect/ui-kit";
import { Effect } from "effect";
import { SplitKeys } from "#ui/split";
import { allDone } from "#ui/steps";
import { BadgeTip, InfoTip } from "#ui/tooltip";

const why = "Resolves on the next successful delivery";

/** The popup, found whether it shows or not. */
const tip = Locator.attr("role", "tooltip");

describe("InfoTip", () => {
  it.effect("is a button with a name, described by its words", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InfoTip, { text: why });
      const button = HtmlLocator.role("button", { name: "More information" });
      s.expect(button).toExist();
      // The words are there while it is closed, so a reader hears them.
      s.expect(tip).toHaveText(why);
      s.expect(tip).toHaveAttribute("id", /-popup$/);
      s.expect(button).toHaveAttribute("aria-describedby", /-popup$/);

      const named = yield* HtmlScene.make(InfoTip, {
        text: why,
        label: "About resolving",
      });
      named
        .expect(HtmlLocator.role("button", { name: "About resolving" }))
        .toExist();
    }),
  );

  it.effect("opens when the kit asks, and closes when it asks again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InfoTip, { text: why });
      const button = HtmlLocator.role("button", { name: "More information" });
      s.expect(button).toHaveAttribute("data-popup-open", false);

      s.childEmit(Tooltip, TooltipEvents.RequestedOpen());
      s.expect(button).toHaveAttribute("data-popup-open", "");

      s.childEmit(Tooltip, TooltipEvents.RequestedClose());
      s.expect(button).toHaveAttribute("data-popup-open", false);
    }),
  );

  it.effect("opens on a press, for a screen with no hover", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InfoTip, { text: why });
      const button = HtmlLocator.role("button", { name: "More information" });
      s.click(button);
      s.expect(button).toHaveAttribute("data-popup-open", "");
      // A second press leaves it open: leaving, Escape or a press elsewhere
      // close it.
      s.click(button);
      s.expect(button).toHaveAttribute("data-popup-open", "");
    }),
  );
});

describe("BadgeTip", () => {
  it.effect("is the badge's word, described by why", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BadgeTip, {
        text: "Held",
        tip: "Failed its check in enforce mode",
        variant: "destructive",
      });
      const badge = HtmlLocator.role("button", { name: "Held" });
      s.expect(badge).toExist();
      s.expect(tip).toHaveText("Failed its check in enforce mode");
      s.click(badge);
      s.expect(badge).toHaveAttribute("data-popup-open", "");
    }),
  );
});

describe("SplitKeys", () => {
  it.effect("names the keys behind a keyboard button", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SplitKeys, {});
      const button = HtmlLocator.role("button", { name: "Keyboard shortcuts" });
      s.expect(button).toExist();
      s.expect(tip).toHaveText(
        /In the list or the panel.*J.*K.*Next, previous.*Enter.*Open.*Esc.*Close/,
      );
      s.expect(Locator.attr("data-slot", "keys")).toExist();

      s.childEmit(Tooltip, TooltipEvents.RequestedOpen());
      s.expect(button).toHaveAttribute("data-popup-open", "");
    }),
  );
});

describe("allDone", () => {
  test("is true only once every step is", () => {
    expect(allDone([{ done: true }, { done: true }])).toBe(true);
    expect(allDone([{ done: true }, { done: false }])).toBe(false);
  });
});
