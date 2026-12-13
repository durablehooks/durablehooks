/** Examples illustrate compatibility without requiring a preset. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import {
  brands,
  providers,
  providersHeading,
  providersNote,
} from "../../Content.ts";
import { Logo } from "../../components/Logo.ts";
import { ExampleInfo } from "./ExampleInfo.ts";

export const Providers = <M>(h: Html.H<M>) =>
  h.div.class(cn("mt-4")).children(
    ExampleInfo(
      h,
      "providers",
      providersHeading,
      h.div.class(cn("mt-3")).children(
        h.p
          .class(
            cn("mx-auto mb-6 max-w-2xl text-balance text-muted-foreground"),
          )
          .children(providersNote),
        h.ul.class(cn("flex flex-wrap gap-x-4 gap-y-3")).children(
          providers.map((key) =>
            h.li
              .key(key)
              .class(
                cn(
                  "inline-flex items-center gap-2 text-sm font-medium whitespace-nowrap text-muted-foreground",
                ),
              )
              .children(Logo(h, { brand: key, size: 17 }), brands[key].name),
          ),
        ),
      ),
    ),
  );
