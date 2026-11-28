/**
 * What the sections of Settings that make something share: a form of one
 * field, a name, with the button that makes the thing, and the line under
 * it that says what went wrong. A name is checked here as the API checks
 * it, so a bad one is refused without asking.
 */
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import type { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";

export const isDisplayName = Schema.is(DisplayName);

/** What a section says to a name the API would refuse. */
export const badName =
  "A name is 1 to 64 characters, with no space at either end.";

/** The field and the button of a form that makes something by its name. */
export const NameFields = <M>(
  h: Html.H<M>,
  options: {
    readonly placeholder: string;
    readonly label: string;
    readonly busy: boolean;
    readonly submit: string;
  },
) => [
  h.input.class(inputVariants({ class: cn("min-w-0 flex-1") })).attrs({
    name: "name",
    type: "text",
    placeholder: options.placeholder,
    "aria-label": options.label,
    maxlength: "64",
    autocomplete: "off",
    required: "",
  }),
  Button(h, { loading: options.busy, props: { type: "submit" } }).children(
    options.busy ? "Creating…" : options.submit,
  ),
];

/** What went wrong with a form, under it. Nothing when nothing did. */
export const FormProblem = <M>(h: Html.H<M>, message: string | null) =>
  message !== null &&
  Hint(h, { tone: "destructive", class: cn("mb-3") })
    .attr("role", "alert")
    .children(message);
