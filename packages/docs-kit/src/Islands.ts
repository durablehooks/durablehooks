/**
 * The directives a page may use beyond plain Markdown, and the attributes
 * each takes. One record serves twice: the compiler passes it to the
 * parser, so an unknown directive or a bad attribute fails the build with
 * its line, and the views decode the attributes they render with it.
 *
 * ```md
 * :::Callout{tone="warning"}
 * Text the reader must not miss.
 * :::
 *
 * :::Steps
 * ### Install
 * ...
 * ### Run it
 * ...
 * :::
 *
 * :::CodeGroup
 * ```bash [npm]
 * npm install
 * ```
 * ```bash [bun]
 * bun install
 * ```
 * :::
 * ```
 *
 * A container inside another needs a longer fence on the outer one:
 * `::::Steps` around a `:::CodeGroup`.
 */
import { Schema } from "effect";

/** How much a callout matters, from a remark to a warning of harm. */
export const Tone = Schema.Literals(["note", "tip", "warning", "danger"]);
export type Tone = typeof Tone.Type;

export const islands = {
  /** A remark set apart from the text, with a tone and an optional title. */
  Callout: Schema.Struct({
    tone: Tone,
    title: Schema.optionalKey(Schema.String),
  }),
  /** Numbered steps: each `###` heading inside starts the next one. */
  Steps: Schema.Struct({}),
  /** Code blocks that say the same thing several ways, each with a title. */
  CodeGroup: Schema.Struct({}),
};
