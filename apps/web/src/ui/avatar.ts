/**
 * An avatar: a mark of colour that stands for someone or something beside
 * its name. A person's is a circle with their initials, a workspace's a
 * square of colour. Both are decoration: the name next to one says whose
 * it is.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const kinds = {
  /** A person, drawn in the inbound colours, with their initials. */
  person: cn(
    "grid size-6 place-items-center rounded-full bg-linear-to-br from-inbound-from to-inbound-to",
    "text-2xs font-semibold tracking-wide text-spectrum-foreground",
  ),
  /** A workspace, drawn in the outbound colours. */
  workspace:
    "size-5 rounded-sm bg-linear-to-br from-outbound-from to-outbound-to",
} as const;

export type AvatarKind = keyof typeof kinds;

/**
 * The avatar's classes, for an element that should look like one: the
 * account menu's button is a person's avatar.
 */
export const avatarVariants = (options: {
  readonly kind: AvatarKind;
  readonly class?: string | undefined;
}): string => cn("shrink-0", kinds[options.kind], options.class);

/** An avatar as decoration, hidden from a screen reader. */
export const Avatar = <Msg>(
  h: Html.H<Msg>,
  options: { readonly kind: AvatarKind; readonly class?: string | undefined },
) => h.span.attr("aria-hidden", "true").class(avatarVariants(options));
