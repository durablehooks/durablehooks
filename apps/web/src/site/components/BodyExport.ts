/** A fixed local target and a separate file keep untrusted request bytes out of shell syntax. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";

export const BodyExport = <M>(
  h: Html.H<M>,
  source: string,
  json = true,
  expanded = false,
) =>
  h.details
    .attrs({
      "data-export": source,
      hidden: "",
      open: expanded ? "" : undefined,
    })
    .class(cn("text-sm"))
    .children(
      h.summary
        .class(cn("cursor-pointer font-medium text-link"))
        .children("Try with cURL"),
      h.p
        .class(cn("my-2 text-xs text-muted-foreground"))
        .children(
          "Save the body as body.json and run this unsigned POST from the same folder. Adjust the path for your handler.",
        ),
      h.pre
        .class(
          cn(
            "mb-2 overflow-auto rounded-md border bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap",
          ),
        )
        .children(
          "curl http://localhost:3000/webhooks" +
            (json
              ? " -H 'Content-Type: application/json'"
              : " -H 'Content-Type: application/octet-stream'") +
            " --data-binary @body.json",
        ),
      h.button
        .attr("type", "button")
        .class(buttonVariants({ size: "sm", variant: "outline" }))
        .children("Download body"),
      h.button
        .attrs({ type: "button", "data-copy-command": "", hidden: "" })
        .class(
          buttonVariants({ size: "sm", variant: "outline", class: cn("ml-2") }),
        )
        .children("Copy cURL"),
    );
