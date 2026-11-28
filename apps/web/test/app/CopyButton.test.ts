/**
 * The copy button: what it shows, that it copies what it was given and
 * says so for a moment, and that a secret stays redacted until the very
 * moment it is put on the clipboard.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Story } from "@effect/ui/testing";
import { Effect, Layer, Redacted } from "effect";
import {
  CopyButtonMessage,
  CopyButtonNoDeps,
  CopyText,
  WaitBeforeReset,
} from "../../src/app/components/CopyButton.ts";
import { Clipboard } from "../../src/app/services/Clipboard.ts";

describe("CopyButton", () => {
  it.effect("is an icon named for what it copies, until it has copied", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CopyButtonNoDeps, {
        text: "env_1",
        label: "Copy the identifier",
      });
      s.click(
        HtmlLocator.role("button", { name: "Copy the identifier" }),
      ).expectExact(CopyText);
      s.resolve(
        CopyText,
        CopyButtonMessage.CompletedCopyText({ copied: true }),
      ).expectExact(WaitBeforeReset);
      s.expect(HtmlLocator.role("button", { name: "Copied" })).toExist();

      s.resolve(WaitBeforeReset, CopyButtonMessage.CompletedWaitBeforeReset());
      s.expect(
        HtmlLocator.role("button", { name: "Copy the identifier" }),
      ).toExist();
    }),
  );

  it.effect("says nothing was copied when the browser would not", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(CopyButtonNoDeps, {
        text: "env_1",
        label: "Copy the identifier",
        caption: "Copy",
      });
      story.send(CopyButtonMessage.ClickedCopy()).expectExact(CopyText);
      story.resolve(
        CopyText,
        CopyButtonMessage.CompletedCopyText({ copied: false }),
      );
      expect(story.model.copied).toBe(false);
      story.expectNone();
    }),
  );

  it.effect("passes a secret on redacted, and copies it in clear", () =>
    Effect.gen(function* () {
      const secret = Redacted.make("dh_secret");
      const story = yield* Story.make(CopyButtonNoDeps, {
        text: secret,
        label: "Copy the key",
      });
      story.send(CopyButtonMessage.ClickedCopy()).expectExact(CopyText);
      // The Command's argument is what the devtools show of it.
      const { text } = story.pending[0]?.command.args as {
        readonly text: unknown;
      };
      expect(Redacted.isRedacted(text)).toBe(true);
      story
        .resolve(
          CopyText,
          CopyButtonMessage.CompletedCopyText({ copied: true }),
        )
        .expectExact(WaitBeforeReset);
      story.resolve(
        WaitBeforeReset,
        CopyButtonMessage.CompletedWaitBeforeReset(),
      );

      const written: Array<string> = [];
      const clipboard = Layer.succeed(
        Clipboard,
        Clipboard.of({
          write: (each) => Effect.sync(() => written.push(each) > 0),
        }),
      );
      const result = yield* CopyText.make({ text: secret }).effect.pipe(
        Effect.provide(CopyText.layerNoDeps.pipe(Layer.provide(clipboard))),
      );
      expect(result).toEqual(
        CopyButtonMessage.CompletedCopyText({ copied: true }),
      );
      expect(written).toEqual(["dh_secret"]);
    }),
  );
});
