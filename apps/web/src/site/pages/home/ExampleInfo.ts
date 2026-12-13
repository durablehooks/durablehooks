/** Long reference material opens in the top layer without reflowing the demo. */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Cross } from "#ui/icons";

export const ExampleInfo = <M, C extends View.Input<M, unknown>>(
  h: Html.H<M>,
  id: string,
  label: string,
  body: C,
) =>
  h.div.class(cn("text-sm")).children(
    h.button
      .attrs({ type: "button", popovertarget: id })
      .class(
        cn(
          "cursor-pointer font-medium text-muted-foreground hover:text-foreground hover:underline",
        ),
      )
      .children(label),
    h.div
      .attrs({ id, popover: "auto", "aria-label": label })
      .class(
        cn(
          "m-auto max-h-96 w-11/12 max-w-lg overflow-auto rounded-xl border bg-popover p-5 text-foreground shadow-lg backdrop:bg-foreground/10",
        ),
      )
      .children(
        h.div
          .class(
            cn("mb-4 flex items-center justify-between gap-4 font-semibold"),
          )
          .children(
            label,
            h.button
              .attrs({
                type: "button",
                popovertarget: id,
                popovertargetaction: "hide",
                "aria-label": "Close " + id,
              })
              .class(cn("cursor-pointer rounded-md p-2 hover:bg-muted"))
              .children(Cross(h)),
          ),
        body,
      ),
  );
