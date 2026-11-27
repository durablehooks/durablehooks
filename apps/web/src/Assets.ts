/**
 * The files the pages load from this origin: the stylesheet, the icon
 * sprite, the live feed's script and the tab icon. Each is held in memory
 * and served under a name that carries a hash of its content, so it can be
 * cached for a year: a change to a file changes its name, and the pages,
 * which are not cached, then ask for the new one.
 *
 * The hash is computed when the module loads, synchronously, because a
 * Worker's global scope cannot wait on `crypto.subtle`. It only has to
 * change when the content does, so a fast non-cryptographic hash is enough.
 */
import { script } from "./LiveFeed.ts";
import * as Sprite from "./Sprite.ts";
import { css } from "./Stylesheet.ts";

/**
 * A 53-bit hash of a string (cyrb53, public domain), as 13 hex digits at
 * most. Stable across runtimes: it uses only `Math.imul` on char codes.
 */
export const contentHash = (value: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
};

export interface Asset {
  /** Where it is served: `/assets/<name>.<hash>.<extension>`. */
  readonly path: string;
  readonly contentType: string;
  readonly body: string;
}

const asset = (
  name: string,
  extension: string,
  contentType: string,
  body: string,
): Asset => ({
  path: `/assets/${name}.${contentHash(body)}.${extension}`,
  contentType,
  body,
});

/** The tab icon: the header's mark, a hook on a dark rounded square. */
const tabIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#171717"/><g transform="translate(6 6) scale(1.25)" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"><path d="M6 3.2v6.3a3 3 0 0 0 6 0V8.2"/><circle cx="6" cy="3.2" r="0.6" fill="#ffffff"/></g></svg>\n`;

export const stylesheet = asset("site", "css", "text/css; charset=utf-8", css);
export const sprite = asset(
  "sprite",
  "svg",
  "image/svg+xml; charset=utf-8",
  Sprite.document,
);
export const liveFeed = asset(
  "live",
  "js",
  "text/javascript; charset=utf-8",
  script,
);
export const icon = asset(
  "icon",
  "svg",
  "image/svg+xml; charset=utf-8",
  tabIcon,
);

/** Every asset, by the path it is served at. */
export const byPath: ReadonlyMap<string, Asset> = new Map(
  [stylesheet, sprite, liveFeed, icon].map((each) => [each.path, each]),
);
