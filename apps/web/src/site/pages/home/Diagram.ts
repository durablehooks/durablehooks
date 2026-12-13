/** The artwork is served separately so the homepage markup stays small. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { hero } from "../../Content.ts";

export const Diagram = <M>(h: Html.H<M>) =>
  h.div
    .attrs({ role: "img", "aria-label": hero.illustration })
    .class(cn("webhook-art"));
