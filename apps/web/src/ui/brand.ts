/**
 * Other companies' marks, drawn in one colour on a tile, so a list of
 * names a person knows reads at a glance. The paths are Simple Icons'
 * (CC0, simpleicons.org), drawn on their 24 by 24 grid, in the colour of
 * the text around them: never a brand's own colour, so a tile sits in the
 * design's tokens in light and dark alike.
 *
 * A name with no mark here gets its initial on the same tile, so every
 * tile is the same size whatever it holds. Presentational only: which
 * name has which mark is the caller's to say.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const paths = {
  stripe:
    "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z",
  github:
    "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  gitlab:
    "m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z",
  shopify:
    "M15.337 23.979l7.216-1.561s-2.604-17.613-2.625-17.73c-.018-.116-.114-.192-.211-.192s-1.929-.136-1.929-.136-1.275-1.274-1.439-1.411c-.045-.037-.075-.057-.121-.074l-.914 21.104h.023zM11.71 11.305s-.81-.424-1.774-.424c-1.447 0-1.504.906-1.504 1.141 0 1.232 3.24 1.715 3.24 4.629 0 2.295-1.44 3.76-3.406 3.76-2.354 0-3.54-1.465-3.54-1.465l.646-2.086s1.245 1.066 2.28 1.066c.675 0 .975-.545.975-.932 0-1.619-2.654-1.694-2.654-4.359-.034-2.237 1.571-4.416 4.827-4.416 1.257 0 1.875.361 1.875.361l-.945 2.715-.02.01zM11.17.83c.136 0 .271.038.405.135-.984.465-2.064 1.639-2.508 3.992-.656.213-1.293.405-1.889.578C7.697 3.75 8.951.84 11.17.84V.83zm1.235 2.949v.135c-.754.232-1.583.484-2.394.736.466-1.777 1.333-2.645 2.085-2.971.193.501.309 1.176.309 2.1zm.539-2.234c.694.074 1.141.867 1.429 1.755-.349.114-.735.231-1.158.366v-.252c0-.752-.096-1.371-.271-1.871v.002zm2.992 1.289c-.02 0-.06.021-.078.021s-.289.075-.714.21c-.423-1.233-1.176-2.37-2.508-2.37h-.115C12.135.209 11.669 0 11.265 0 8.159 0 6.675 3.877 6.21 5.846c-1.194.365-2.063.636-2.16.674-.675.213-.694.232-.772.87-.075.462-1.83 14.063-1.83 14.063L15.009 24l.927-21.166z",
} as const;

/** The names that have a mark of their own. */
export type BrandName = keyof typeof paths;

const isBrand = (name: string): name is BrandName => Object.hasOwn(paths, name);

const sizes = {
  /** The mark alone, with no tile of its own, inside a badge. */
  xs: { tile: "size-3 border-0 bg-transparent text-2xs", glyph: 11 },
  sm: { tile: "size-5 rounded-sm text-2xs", glyph: 11 },
  md: { tile: "size-7 rounded-md text-xs", glyph: 15 },
  lg: { tile: "size-9 rounded-lg text-sm", glyph: 19 },
} as const;

export type BrandSize = keyof typeof sizes;

/**
 * The tile alone, for a glyph that is not a company's (a destination's
 * globe, a source with no provider): the same size and frame as a mark's,
 * so a column of them lines up. Its children are the glyph.
 */
export const MarkTile = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly size?: BrandSize | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  h.span
    .attrs({ "aria-hidden": "true", "data-slot": "brand-mark" })
    .class(
      cn(
        "grid shrink-0 place-items-center border bg-background font-semibold text-foreground",
        sizes[options.size ?? "md"].tile,
        options.class,
      ),
    );

/** How large a glyph drawn on a `MarkTile` of a size is. */
export const glyphSize = (size: BrandSize = "md"): number => sizes[size].glyph;

/**
 * A company's mark on a tile, as decoration: the name beside it says
 * whose it is. `name` is the key a mark is kept under (`stripe`), `title`
 * the name whose initial stands in for a mark there is not.
 */
export const BrandMark = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly name: string;
    readonly title: string;
    readonly size?: BrandSize | undefined;
    readonly class?: string | undefined;
  },
) => {
  const size = sizes[options.size ?? "md"];
  return MarkTile(h, { size: options.size, class: options.class }).children(
    isBrand(options.name)
      ? h.svg
          .attrs({
            width: String(size.glyph),
            height: String(size.glyph),
            viewBox: "0 0 24 24",
            fill: "currentColor",
          })
          .children(h.path.attr("d", paths[options.name]))
      : options.title.slice(0, 1).toUpperCase(),
  );
};
