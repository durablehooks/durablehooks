/**
 * Where the docs script says what it did, for a screen reader: "Copied the
 * code". It is out of sight and polite, so it never interrupts.
 */
import type { Html } from "@effect/ui/html";
import { cx } from "./cx.ts";

export const Announcer = <Msg>(h: Html.H<Msg>) =>
  h.div
    .attrs({ "aria-live": "polite", "data-docs-live": "" })
    .class(cx("sr-only"));
