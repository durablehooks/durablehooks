/** Native radios keep the provider, event and failure case independently keyboard accessible. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { BrandMark } from "#ui/brand";
import { examples, providerNames, providers } from "../ToolEvents.ts";

const option = cn(
  "flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border bg-background p-3 text-sm hover:bg-muted",
  "has-checked:border-foreground has-checked:bg-muted has-focus-visible:outline-2 has-focus-visible:outline-ring",
);
const radio = <M>(
  h: Html.H<M>,
  name: string,
  value: string,
  checked: boolean,
) =>
  h.input
    .attrs({
      name,
      value,
      type: "radio",
      checked: checked ? "" : undefined,
      autocomplete: "off",
    })
    .class(cn("size-3.5 shrink-0 cursor-pointer accent-foreground"));

export const ProviderChoices = <M>(h: Html.H<M>) =>
  h.fieldset.class(cn("col-span-full min-w-0")).children(
    h.legend.class(cn("mb-2 text-sm font-medium")).children("Provider"),
    h.div.class(cn("grid grid-cols-3 gap-3 max-sm:gap-2")).children(
      providerNames.map((name) => {
        const { title } = providers[name];
        return h.label
          .key(name)
          .class(
            cn(
              option,
              "max-sm:flex-col max-sm:gap-1 max-sm:p-2 max-sm:text-xs",
            ),
          )
          .children(
            BrandMark(h, { name, title, size: "lg" }),
            h.span.class(cn("flex-1 font-medium")).children(title),
            radio(h, "provider", name, name === "stripe"),
          );
      }),
    ),
  );

export const EventChoices = <M>(h: Html.H<M>) =>
  h.div.class(cn("min-w-0 md:col-span-3")).children(
    providerNames.map((name) =>
      h.fieldset
        .key(name)
        .attrs({
          "data-events": name,
          hidden: name === "stripe" ? undefined : "",
        })
        .class(cn("min-w-0"))
        .children(
          h.legend
            .class(cn("mb-2 text-sm font-medium"))
            .children("Example event"),
          h.div
            .class(
              cn("grid max-h-64 gap-1.5 overflow-y-auto p-0.5 md:max-h-none"),
            )
            .children(
              examples
                .filter((example) => example.provider === name)
                .map(({ fixture, value }) =>
                  h.label
                    .key(value)
                    .class(cn(option, "items-start gap-2.5 py-2.5"))
                    .children(
                      radio(h, "event-" + name, value, value === name),
                      h.span
                        .class(cn("grid min-w-0 gap-1"))
                        .children(
                          h.span
                            .class(
                              cn("font-mono text-xs font-medium break-all"),
                            )
                            .children(fixture.event),
                          h.span
                            .class(
                              cn(
                                "text-xs leading-relaxed text-muted-foreground",
                              ),
                            )
                            .children(fixture.description),
                        ),
                    ),
                ),
            ),
        ),
    ),
  );

export const TestCases = <M>(h: Html.H<M>) =>
  h.fieldset
    .attr("id", "cases")
    .class(cn("min-w-0"))
    .children(
      h.legend.class(cn("mb-2 text-sm font-medium")).children("Test case"),
      h.div.class(cn("flex flex-wrap gap-2")).children(
        (
          [
            ["valid", "Valid signature"],
            ["expired", "Expired timestamp"],
            ["changed", "Changed body"],
          ] as const
        ).map(([value, title]) =>
          h.label
            .key(value)
            .class(cn(option, "gap-1.5 px-2 py-1.5 text-xs"))
            .children(radio(h, "scenario", value, value === "valid"), title),
        ),
      ),
    );
