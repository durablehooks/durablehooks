/**
 * Which provider a source verifies as, shown as the provider: its mark
 * beside its name, so "Stripe" reads as Stripe's preset at a glance and
 * not as one more word. A source that names no preset (an HMAC of its
 * own) gets the pattern's name, on a tile with its initial.
 *
 * The mark is the component library's (`#ui/brand`); a preset's name is
 * the key it is kept under, since `stripe` in a config file and the mark
 * are the same provider. A source that does not verify has no provider,
 * and is drawn as any webhook (`SourceMark`).
 */
import type { SourceVerify } from "@durablehooks/api/Sources";
import { titles } from "@durablehooks/signatures/domain/Patterns";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { BrandMark, type BrandSize, glyphSize, MarkTile } from "#ui/brand";
import * as Icons from "#ui/icons";

/** A provider, as a source's `verify` or a verdict's scheme names it. */
export interface ProviderNamed {
  /** The preset's name (`stripe`), else the pattern's (`hmac`). */
  readonly name: string;
  /** What a person reads it as: `Stripe`, or `HMAC`. */
  readonly title: string;
}

/** The provider's mark alone, as decoration beside its name. */
export const ProviderMark = <M>(
  h: Html.H<M>,
  provider: ProviderNamed,
  options: {
    readonly size?: BrandSize | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  BrandMark(h, {
    name: provider.name,
    title: provider.title,
    size: options.size,
    class: options.class,
  });

/**
 * The provider's mark and name, with an optional line under the name
 * (what kind of check it is: "Preset", "HMAC-SHA256 in stripe-signature").
 */
export const ProviderName = <M>(
  h: Html.H<M>,
  provider: ProviderNamed,
  options: {
    readonly caption?: string | undefined;
    readonly size?: BrandSize | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  h.span
    .attrs({ "data-slot": "provider", "data-provider": provider.name })
    .class(cn("inline-flex min-w-0 items-center gap-2", options.class))
    .children(
      ProviderMark(h, provider, { size: options.size }),
      h.span.class(cn("flex min-w-0 flex-col leading-tight")).children(
        h.span
          .class(cn("truncate font-medium text-foreground"))
          .children(provider.title),
        options.caption !== undefined &&
          h.span
            // It wraps, rather than lose what it says on a phone.
            .class(cn("text-xs text-muted-foreground"))
            .children(options.caption),
      ),
    );

/**
 * A source's mark, from how it verifies: its provider's, the pattern's
 * initial for one written out as a pattern, and for a source that does not
 * verify, a webhook's, since who sends it is not known.
 */
export const SourceMark = <M>(
  h: Html.H<M>,
  verify: SourceVerify | null,
  options: {
    readonly size?: BrandSize | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  verify === null
    ? MarkTile(h, {
        size: options.size,
        class: cn("text-muted-foreground", options.class),
      }).children(Icons.Webhook(h, glyphSize(options.size)))
    : ProviderMark(
        h,
        verify.preset ?? {
          name: verify.pattern,
          title:
            titles[verify.pattern as keyof typeof titles] ?? verify.pattern,
        },
        options,
      );
