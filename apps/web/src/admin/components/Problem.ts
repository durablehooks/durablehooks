/**
 * What a list or a card of the control plane shows when its data could not
 * be read, in the same words on every screen, from the `Failure` its query
 * reported. The look is the component library's `State`.
 */
import type { Html } from "@effect/ui/html";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Button, buttonVariants } from "#ui/button";
import { State } from "#ui/state";
import type { Failure, FailureReason } from "../services/Failure.ts";

const titles: Readonly<Record<FailureReason, string>> = {
  "signed-out": "You are signed out",
  forbidden: "This account is not an operator",
  "not-found": "Not found",
  conflict: "This cannot be done",
  unreachable: "This could not be loaded",
  unreadable: "This could not be read",
};

/** Why a read failed, when it failed in a way the control plane names. */
export const failureOf = <A>(
  result: AsyncResult.AsyncResult<A, Failure>,
): Failure | undefined => Option.getOrUndefined(AsyncResult.error(result));

/**
 * What a card or table shows when its data could not be read. Given
 * `retry`, the message a "Try again" button sends, it offers to read again
 * when nothing answered, which is worth trying at once.
 */
export const Problem = <M>(
  h: Html.H<M>,
  failure: Failure | undefined,
  retry?: M,
) =>
  State(h, {
    alert: true,
    title:
      failure === undefined
        ? "This could not be loaded"
        : titles[failure.reason],
    text:
      failure?.message ?? "Something went wrong. Reload the page to try again.",
    action:
      failure?.reason === "signed-out"
        ? // A full reload asks again who is signed in, and shows the way in.
          h.a
            .class(buttonVariants({ variant: "outline", size: "sm" }))
            .attr("href", globalThis.location?.href ?? "")
            .children("Sign in again")
        : retry !== undefined &&
            (failure === undefined || failure.reason === "unreachable")
          ? Button(h, {
              variant: "outline",
              size: "sm",
              onPress: retry,
            }).children("Try again")
          : undefined,
  });
