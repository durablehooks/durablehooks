/**
 * The field above a list of the control plane that narrows it by a
 * fragment of a name or an address. The fragment is in the address, so the
 * screen gives what the address holds, and is told what was sent when the
 * form is.
 *
 * The form is read when it is sent, like every form here, and keyed by the
 * fragment it starts from: when the address changes under it (Back, a
 * link), a new form starts from the new fragment.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { InputGroup, InputIcon } from "#ui/input";

export const Search = <Msg>(
  h: Html.H<Msg>,
  options: {
    /** What the field asks for, read by a screen reader and shown inside it. */
    readonly label: string;
    readonly placeholder: string;
    /** The fragment the list is narrowed by now, if any. */
    readonly value: string | undefined;
    /** The address of the list without the fragment, when there is one. */
    readonly clear: string | null;
    readonly onSubmit: (text: string) => Msg;
  },
) =>
  h.form
    .key(`search:${options.value ?? ""}`)
    .attrs({ role: "search", "aria-label": options.label })
    .attr("data-slot", "search-form")
    .class(cn("mb-3 flex max-w-130 items-center gap-2"))
    .on("submit", ({ entries }) =>
      options.onSubmit(entries.find(([name]) => name === "q")?.[1] ?? ""),
    )
    .children(
      InputGroup(h, { class: cn("min-w-0 flex-1") }).children(
        InputIcon(h).children(Icons.Search(h)),
        h.input
          .class(
            cn(
              "min-w-0 flex-1 px-2 outline-none placeholder:text-faint-foreground",
            ),
          )
          .attrs({
            name: "q",
            type: "search",
            value: options.value ?? "",
            placeholder: options.placeholder,
            "aria-label": options.label,
            autocomplete: "off",
            spellcheck: "false",
          }),
      ),
      Button(h, { variant: "outline", props: { type: "submit" } }).children(
        "Search",
      ),
      options.clear !== null &&
        h.a
          .class(buttonVariants({ variant: "ghost" }))
          .attr("href", options.clear)
          .children("Clear"),
    );
