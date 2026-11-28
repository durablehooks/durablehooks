/**
 * A brand's logo. The home page shows some thirty of them, a few more than
 * once, and each is a long path: so every path is written into the page
 * one time, as a symbol (`LogoSprite`), and a `Logo` is a few bytes that
 * point at it. Nothing is fetched for them.
 *
 * A logo is drawn in its brand's own colour where the tokens have one, and
 * otherwise in the colour of the text around it.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { type BrandKey, brands } from "../Content.ts";
import { paths } from "../Logos.ts";

/** The class that sets each brand's colour, written out so that the stylesheet has it. */
const colours: Readonly<Partial<Record<BrandKey, string>>> = {
  stripe: "text-logo-stripe",
  shopify: "text-logo-shopify",
  clerk: "text-logo-clerk",
  twilio: "text-logo-twilio",
  linear: "text-logo-linear",
  slack: "text-logo-slack",
  discord: "text-logo-discord",
  supabase: "text-logo-supabase",
  hubspot: "text-logo-hubspot",
  gitlab: "text-logo-gitlab",
  zoom: "text-logo-zoom",
  paypal: "text-logo-paypal",
  twitch: "text-logo-twitch",
  cloudflare: "text-logo-cloudflare",
  amazonsqs: "text-logo-amazonsqs",
  amazons3: "text-logo-amazons3",
  googlepubsub: "text-logo-googlepubsub",
  rabbitmq: "text-logo-rabbitmq",
  snowflake: "text-logo-snowflake",
  datadog: "text-logo-datadog",
  microsoftteams: "text-logo-microsoftteams",
  pagerduty: "text-logo-pagerduty",
  opsgenie: "text-logo-opsgenie",
};

/** The class for a brand's colour, or nothing for a brand that has none. */
export const logoColour = (brand: BrandKey): string | undefined =>
  colours[brand];

/** The id of a brand's symbol, for anything that draws it with `use`. */
export const logoId = (brand: BrandKey): string => `logo-${brand}`;

/**
 * Every logo's drawing, once, taking no room on the page. A page that
 * shows a `Logo` holds one of these.
 */
export const LogoSprite = <M>(h: Html.H<M>) =>
  h.svg
    .attr("aria-hidden", "true")
    .class(cn("absolute size-0 overflow-hidden"))
    .children(
      (Object.keys(brands) as ReadonlyArray<BrandKey>).map((brand) =>
        h.symbol
          .key(brand)
          .attrs({ id: logoId(brand), viewBox: "0 0 24 24" })
          .children(h.path.attrs({ fill: "currentColor", d: paths[brand] })),
      ),
    );

/**
 * One brand's logo, `size` pixels square. With a `label` it is an image
 * with that name; without one it is decoration beside the brand's name.
 */
export const Logo = <M>(
  h: Html.H<M>,
  options: {
    readonly brand: BrandKey;
    readonly size: number;
    readonly label?: string | undefined;
  },
) =>
  h.svg
    .attrs({
      width: String(options.size),
      height: String(options.size),
      role: options.label === undefined ? undefined : "img",
      "aria-label": options.label,
      "aria-hidden": options.label === undefined ? "true" : undefined,
    })
    .class(cn("shrink-0", logoColour(options.brand)))
    .children(h.use.attr("href", `#${logoId(options.brand)}`));
