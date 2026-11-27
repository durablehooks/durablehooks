/**
 * The pricing page, `/pricing`: the Pricing screen of
 * `docs/mockups/marketing.html`, laid out from `plans` in `Content.ts`.
 * Every price and limit there is a placeholder.
 */
import { type Plan, plans, pricing } from "./Content.ts";
import { escape } from "./Html.ts";
import * as Layout from "./Layout.ts";
import type { Links } from "./Links.ts";

const plan = (links: Links) => (each: Plan) => {
  const tag =
    each.tag === undefined
      ? ""
      : ` <span class="tag">${escape(each.tag)}</span>`;
  const per = each.per === undefined ? "" : `<span>${escape(each.per)}</span>`;
  const features = each.features
    .map(
      (feature) =>
        `<li><span class="dot delivered"></span>${escape(feature)}</li>`,
    )
    .join("\n          ");
  return `<div class="card plan${each.featured ? " featured" : ""}">
        <h2>${escape(each.name)}${tag}</h2>
        <div class="price">
          ${escape(each.price)}${per}
          <small>${escape(each.blurb)}</small>
        </div>
        <ul>
          ${features}
        </ul>
        <a class="btn${each.featured ? " primary" : ""} lg" href="${escape(links[each.action.link])}">${escape(each.action.label)}</a>
      </div>`;
};

/** The whole page. */
export const render = (links: Links): string =>
  Layout.document(links, {
    title: "Pricing · Durablehooks",
    description: `${pricing.heading}. ${pricing.lede}`,
    current: "pricing",
    main: `  <div class="wrap">
    <div class="pagehead">
      <h1>${escape(pricing.heading)}</h1>
      <p class="lede">${escape(pricing.lede)}</p>
    </div>
    <div class="plans">
      ${plans.map(plan(links)).join("\n      ")}
    </div>
  </div>`,
  });
