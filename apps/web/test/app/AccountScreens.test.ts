/**
 * The approval of a `dh login` code. It is sent what a person would do and
 * asked what it shows and what it asks for. The way in itself is in
 * `WayIn.test.ts`.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import { normalize, pretty } from "../../src/app/domain/DeviceCode.ts";
import {
  Decide,
  DevicePageMessage,
  DevicePageNoDeps,
} from "../../src/app/pages/device/DevicePage.ts";
import { Review, troubleWith } from "../../src/app/queries/ReviewCode.ts";
import { SignInRefused } from "../../src/app/services/SignIn.ts";
import { AppRoute } from "../../src/app/routes.ts";

describe("DevicePage", () => {
  const open = (code?: string) =>
    HtmlScene.make(DevicePageNoDeps, {
      route: AppRoute.Device({
        search: code === undefined ? {} : { user_code: code },
      }),
      email: "mara@acme.test",
    });

  it.effect("reads a code however it was typed", () =>
    Effect.sync(() => {
      expect(normalize(" abcd-efgh ")).toBe("ABCDEFGH");
      expect(pretty("ABCDEFGH")).toBe("ABCD-EFGH");
      expect(pretty("ABC")).toBe("ABC");
    }),
  );

  it.effect("asks for the code when the address has none", () =>
    Effect.gen(function* () {
      const s = yield* open();

      s.expect(Locator.text("Enter the code from your terminal")).toExist();
      s.expect(HtmlLocator.label("Code")).toExist();
    }),
  );

  it.effect("shows the code and the account, and approves it", () =>
    Effect.gen(function* () {
      const s = yield* open("abcd-efgh");
      s.expect(Locator.text("Checking the code…")).toExist();

      s.loaded("review", Review.Ready());
      s.expect(Locator.attr("data-slot", "user-code")).toHaveText("ABCD-EFGH");
      s.expect(Locator.text("mara@acme.test")).toExist();

      s.click(HtmlLocator.role("button", { name: "Approve" })).expectExact(
        Decide,
      );
      expect(s.pending[0]?.command.args).toEqual({
        code: "ABCDEFGH",
        decision: "approve",
      });
      s.resolve(
        Decide,
        DevicePageMessage.SucceededDecide({ decision: "approve" }),
      );
      s.expect(Locator.text("The CLI is signed in")).toExist();
    }),
  );

  it.effect("says a code the sign-in system never issued is not valid", () =>
    Effect.gen(function* () {
      const s = yield* open("ZZZZZZZZ");
      // As the sign-in system answers it (400, `invalid_request`,
      // `test/integration/hosted.test.ts`), and `SignIn` reads that answer.
      s.loaded(
        "review",
        Review.Refused({
          trouble: troubleWith(
            new SignInRefused({
              status: 400,
              message: "Invalid user code",
              code: "invalid_request",
              retryAfter: null,
            }),
          ),
        }),
      );

      s.expect(Locator.text("This code is not valid")).toExist();
      s.expect(
        Locator.text("Run dh login again in your terminal for a new code."),
      ).toExist();
      s.expect(HtmlLocator.role("button", { name: "Approve" })).toBeAbsent();
    }),
  );

  it.effect("says what is wrong with a code that cannot be approved", () =>
    Effect.gen(function* () {
      const s = yield* open("ABCDEFGH");
      s.loaded(
        "review",
        Review.Refused({
          trouble: {
            title: "This code has expired",
            text: "A code lasts 10 minutes.",
          },
        }),
      );

      s.expect(Locator.text("This code has expired")).toExist();
      s.expect(HtmlLocator.role("button", { name: "Approve" })).toBeAbsent();
      s.expect(
        HtmlLocator.role("link", { name: "Enter another code" }),
      ).toHaveAttribute("href", "/device");
    }),
  );
});
