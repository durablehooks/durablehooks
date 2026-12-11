/**
 * How `/favicon.ico` is served. The file is a static asset `Build.ts`
 * writes at the root of the web Worker's directory (`FaviconIco.ts`), so
 * the asset layer answers it before the Worker runs, and the headers it
 * adds are this rule, in the `_headers` form the asset layer reads, given
 * to it by the Worker's props.
 *
 * It is cached for a week: crawlers and unfurlers ask for it blindly and
 * often, and its address cannot change with it, so a new mark reaches
 * them within the week, which is soon enough for an icon.
 */

/** Where the icon is, on the web origin and in its directory. */
export const path = "/favicon.ico";

/** Its file's name in the web Worker's directory. */
export const fileName = "favicon.ico";

export const cacheControl = "public, max-age=604800";

/** The asset layer's rules for the web Worker's static files. */
export const headersRule = `${path}
  Cache-Control: ${cacheControl}
  X-Content-Type-Options: nosniff
`;
