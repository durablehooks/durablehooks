/**
 * What an operator pasted into the control plane's find, read as what it
 * most likely is: an environment's identifier, a key's, a key's hint, an
 * ingest address, a slug, or text to search people and workspaces by. Of
 * text with a URL in it that is not an ingest address only the URL's host
 * is read: the rest can be a credential, and names nothing the find looks
 * up.
 *
 * It is one pure function so the browser reads text exactly as the admin
 * Worker does: the screen refuses a whole API key before it is ever sent,
 * and the Worker, reading the same text the same way, looks nothing up for
 * one that arrives anyway. A secret is the one reading that keeps nothing of
 * the text, so it cannot travel further by accident.
 *
 * Identifiers are recognised by their own Schemas. The sign-in system's
 * identifiers (people's and workspaces') have no shape of their own that
 * tells them from text, so they are not a reading here: a search for text
 * also tries the text as one of them.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { ApiKeyId, hintLength, secretPrefix } from "./ApiKey.ts";
import { EnvironmentSlug } from "./EnvironmentSlug.ts";

/** Nothing to look up. */
export const Empty = Schema.TaggedStruct("Empty", {});

/**
 * An API key's secret, or text with one in it. Never looked up, and none
 * of the text is kept.
 */
export const Secret = Schema.TaggedStruct("Secret", {});

export const ByEnvironmentId = Schema.TaggedStruct("EnvironmentId", {
  id: EnvironmentId,
});

export const ByApiKeyId = Schema.TaggedStruct("ApiKeyId", { id: ApiKeyId });

/** The start of a key's secret as its owners are shown it: `dh_` and up to six more. */
export const ByKeyHint = Schema.TaggedStruct("KeyHint", {
  hint: Schema.String,
});

/** An ingest URL or path, `/in/<slug>` with or without a source after it. */
export const ByIngestAddress = Schema.TaggedStruct("IngestAddress", {
  slug: EnvironmentSlug,
});

export const BySlug = Schema.TaggedStruct("Slug", { slug: EnvironmentSlug });

/** Anything else: a fragment of an address or a name, or the sign-in system's identifier. */
export const ByText = Schema.TaggedStruct("Text", { text: Schema.String });

export const FindQuery = Schema.Union([
  Empty,
  Secret,
  ByEnvironmentId,
  ByApiKeyId,
  ByKeyHint,
  ByIngestAddress,
  BySlug,
  ByText,
]);
export type FindQuery = typeof FindQuery.Type;

/** How a text was read: the tag of its `FindQuery`. */
export const Reading = Schema.Literals([
  "Empty",
  "Secret",
  "EnvironmentId",
  "ApiKeyId",
  "KeyHint",
  "IngestAddress",
  "Slug",
  "Text",
]);
export type Reading = typeof Reading.Type;

/**
 * A secret's characters after the prefix, more of them than a hint has,
 * standing as a word of its own: what the find refuses wherever in the text
 * it is, so a pasted `Authorization` header is refused too.
 */
const secretInText = new RegExp(
  `(?:^|[^A-Za-z0-9_-])${secretPrefix}[A-Za-z0-9_-]{${hintLength - secretPrefix.length + 1},}`,
);

/** What owners are shown after a hint, and may be pasted with it. */
const ellipsis = /(?:…|\.\.\.)$/;

/** The first segment after `/in/` in a URL or a path. */
const ingestSegment = /(?:^|\/)in\/([^/?#]+)/;

/**
 * A URL anywhere in the text: anything with `://` after a scheme, and a
 * web address written without the slashes (`https:example.test/x`), which
 * a URL parser reads as one all the same. Not `Acme: Corp`, nor an
 * address with a colon in it, which are text. The four schemes need no
 * word boundary before them: with the line breaks dropped, as a URL
 * parser drops them, a URL on the line after a word runs on from it. So
 * `news:today` is read as the host `today`; nobody is looked for by that.
 */
const urlInText = /\b[a-z][a-z0-9+.-]*:\/\/\S+|(?:https?|wss?):\S+/gi;

/** The host of a URL found in the text, or nothing for what is not one. */
const hostOf = (url: string): string =>
  URL.canParse(url) ? new URL(url).host : "";

const isEnvironmentId = Schema.is(EnvironmentId);
const isApiKeyId = Schema.is(ApiKeyId);
const isSlug = Schema.is(EnvironmentSlug);

/** The path of a URL, or the text itself when it is not one. */
const pathOf = (text: string): string =>
  URL.canParse(text) ? new URL(text).pathname : text;

/** Reads what an operator pasted. */
export const read = (input: string): FindQuery => {
  const text = input.trim();
  if (text === "") {
    return Empty.make({});
  }
  if (secretInText.test(text)) {
    return Secret.make({});
  }
  if (text.startsWith(secretPrefix)) {
    const hint = text.replace(ellipsis, "");
    // Longer than a hint and not caught above: a secret with something
    // after it a secret does not have. Refused all the same.
    if (hint.length > hintLength) {
      return Secret.make({});
    }
    if (hint.length > secretPrefix.length) {
      return ByKeyHint.make({ hint });
    }
  }
  if (isEnvironmentId(text)) {
    return ByEnvironmentId.make({ id: text });
  }
  if (isApiKeyId(text)) {
    return ByApiKeyId.make({ id: text });
  }
  const segment = ingestSegment.exec(pathOf(text))?.[1];
  if (segment !== undefined && isSlug(segment)) {
    return ByIngestAddress.make({ slug: segment });
  }
  if (isSlug(text)) {
    return BySlug.make({ slug: text });
  }
  // Any other URL (a destination's, pasted from a ticket, alone or in a
  // sentence) names nothing the find knows, and its path or query can be a
  // credential: a chat webhook's URL has its secret in the path. Text with
  // a URL in it is read as that URL's host and nothing else: where a URL
  // pasted with spaces in it ends cannot be told, so none of the rest is
  // kept either.
  // A URL parser drops tabs and line breaks from inside a URL, so they are
  // dropped before one is looked for: `https:<tab>host/secret` is a URL.
  const [url] = text.replace(/[\t\n\r]/g, "").match(urlInText) ?? [];
  if (url !== undefined) {
    const host = hostOf(url);
    return host === "" ? Empty.make({}) : ByText.make({ text: host });
  }
  return ByText.make({ text });
};

/**
 * What of a reading is sent on, to the address and to the API: only what
 * it was read as, never the whole of what was pasted. An ingest URL is
 * sent as its path to the slug, so a token in its query or a password
 * before its host goes nowhere; an identifier, a hint or a slug as itself;
 * text as it was typed, since a search needs all of it. `null` for nothing
 * and for a secret, which are never sent.
 */
export const sent = (query: FindQuery): string | null => {
  switch (query._tag) {
    case "Empty":
    case "Secret":
      return null;
    case "EnvironmentId":
    case "ApiKeyId":
      return query.id;
    case "KeyHint":
      return query.hint;
    case "IngestAddress":
      return `/in/${query.slug}`;
    case "Slug":
      return query.slug;
    case "Text":
      return query.text;
  }
};
