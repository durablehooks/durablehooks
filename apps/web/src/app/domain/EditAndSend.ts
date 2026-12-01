/**
 * Edit and send, on a request (docs/definition.md, "Edit and send"): what
 * the dialog prefills from the stored request, what it leaves out, and how
 * what was typed is read when it is sent.
 *
 * What is sent is a new test event to the request's source, through the
 * test-event endpoint: the service signs it with the source's own secret
 * as its scheme signs, and receives it as any webhook, marked as a test.
 * So the headers a scheme makes (a signature, its time, its id: every
 * header its check reads) are left out of the prefill, for the scheme
 * routing gives the source now and the one the request was checked as;
 * so are ours (`x-durablehooks-*`) and those of one hop or of the network
 * it came in on, which a delivery never forwards. What is left is what the
 * receiver reads, as text, one `name: value` a line.
 *
 * A body is edited as text, up to `maxEditableBytes`: one that is not
 * text, or larger, is not offered, and Replay is.
 *
 * Pure, so every case is a row in a table.
 */
import { isDropped } from "@durablehooks/delivery/domain/ForwardedHeaders";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { SourceName } from "@durablehooks/routing/domain/Names";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Result, Schema } from "effect";
import * as Format from "#lib/format";
import * as Verdict from "./Verdict.ts";

/** The most of a body the dialog edits, and sends: 256 KiB. */
export const maxEditableBytes = 256 * 1024;

/** That limit, as a sentence says it. */
const maxEditableWords = "256 KB";

const isSourceName = Schema.is(SourceName);
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

/** A stored body, as the dialog can take it. */
export type Editable =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Binary"; readonly size: number }
  | { readonly _tag: "TooLarge"; readonly size: number };

/** Whether a body can be edited here, and its text when it can. */
export const editable = (body: Uint8Array): Editable => {
  if (body.byteLength > maxEditableBytes) {
    return { _tag: "TooLarge", size: body.byteLength };
  }
  try {
    return { _tag: "Text", text: decoder.decode(body) };
  } catch {
    return { _tag: "Binary", size: body.byteLength };
  }
};

/** Why a body cannot be edited, in a sentence. */
export const notEditable = (
  body: Exclude<Editable, { readonly _tag: "Text" }>,
): string =>
  body._tag === "Binary"
    ? `Its body is ${Format.bytes(body.size)} that are not text, so it cannot be edited here.`
    : `Its body is ${Format.bytes(body.size)}, more than the ${maxEditableWords} that can be edited here.`;

/**
 * Headers the network or the sender's client added, which a delivery
 * forwards but describe no webhook: a trace's context.
 */
const network = new Set(["traceparent", "tracestate"]);

/**
 * The headers a scheme makes when the service signs a test event: every
 * header its check reads, for the scheme routing gives the source now and
 * for the one the request was checked as, by name, in lower case.
 */
export const madeHeaders = (input: {
  /** The routing in force, if it has been read. */
  readonly routing: AppliedRouting | undefined;
  readonly source: string;
  /** The scheme the request was checked as, if it was. */
  readonly checkedAs: string | undefined;
}): ReadonlySet<string> => {
  const { routing, source, checkedAs } = input;
  const verifies: Array<Presets.Verify> = [];
  if (routing !== undefined && isSourceName(source)) {
    const now = Verdict.verifyOf(routing.definition.verifyOf(source));
    if (now !== undefined) verifies.push(now);
  }
  if (checkedAs !== undefined && Verdict.presetOf(checkedAs) !== undefined) {
    verifies.push(checkedAs as Presets.PresetName);
  }
  return new Set(
    verifies.flatMap((verify) =>
      Presets.resolve(verify).reads.map((name) => name.toLowerCase()),
    ),
  );
};

/** Whether a header a sender may type is never sent on by a delivery. */
const neverForwarded = (name: string): boolean => isDropped(name);

/** Whether the prefill leaves a header out, and why, in a word. */
const leftOut = (
  name: string,
  made: ReadonlySet<string>,
): "made" | "ours" | "hop" | undefined =>
  name.startsWith("x-durablehooks-")
    ? "ours"
    : made.has(name)
      ? "made"
      : neverForwarded(name) || network.has(name)
        ? "hop"
        : undefined;

/** What the dialog starts with: the headers as text, and what it left out. */
export interface Prefill {
  /** One `name: value` a line, by name. */
  readonly text: string;
  /** The names left out because the scheme makes them. */
  readonly made: ReadonlyArray<string>;
  /** The names left out as ours, or of one hop or the network. */
  readonly dropped: ReadonlyArray<string>;
}

/** The stored request's headers, as the dialog prefills them. */
export const prefill = (
  headers: Readonly<Record<string, string>>,
  made: ReadonlySet<string>,
): Prefill => {
  const lines: Array<string> = [];
  const madeNames: Array<string> = [];
  const dropped: Array<string> = [];
  for (const [name, value] of Object.entries(headers).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const lower = name.toLowerCase();
    switch (leftOut(lower, made)) {
      case "made":
        madeNames.push(lower);
        break;
      case "ours":
      case "hop":
        dropped.push(lower);
        break;
      case undefined:
        lines.push(`${lower}: ${value}`);
    }
  }
  return { text: lines.join("\n"), made: madeNames, dropped };
};

/** A header's name, as HTTP allows one. */
const token = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;

/**
 * The headers typed, read: one `name: value` a line, blank lines passed
 * over, names in lower case. Refused with the line that is wrong: one
 * with no name or colon, a name HTTP does not allow, a name given twice,
 * or one a delivery never sends on (ours, or of one hop).
 */
export const readHeaders = (
  text: string,
): Result.Result<Record<string, string>, string> => {
  const headers: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    const at = line.indexOf(":");
    const name = (at === -1 ? line : line.slice(0, at)).trim().toLowerCase();
    if (at === -1 || name === "") {
      return Result.fail(
        `Line ${index + 1} of the headers is not name: value.`,
      );
    }
    if (!token.test(name)) {
      return Result.fail(
        `Line ${index + 1}: "${name}" is not a header name HTTP allows.`,
      );
    }
    if (Object.hasOwn(headers, name)) {
      return Result.fail(`${name} is given twice. Give each header once.`);
    }
    if (name.startsWith("x-durablehooks-") || neverForwarded(name)) {
      return Result.fail(
        `${name} is never sent on to a destination. Leave it out.`,
      );
    }
    headers[name] = line.slice(at + 1).trim();
  }
  return Result.succeed(headers);
};

/** The body typed, refused when it is more than can be sent from here. */
export const readBody = (text: string): Result.Result<string, string> =>
  encoder.encode(text).byteLength > maxEditableBytes
    ? Result.fail(
        `The body is more than the ${maxEditableWords} that can be sent from here.`,
      )
    : Result.succeed(text);

/** Whether routing in force sends the source nowhere; `undefined` unread. */
export const routedNowhere = (
  routing: AppliedRouting | undefined,
  source: string,
): boolean | undefined =>
  routing === undefined
    ? undefined
    : !isSourceName(source) ||
      routing.definition.targetsFor(source).length === 0;

/**
 * What a test event is sent as, where the request arrived otherwise: it is
 * always `POST /<source>`, with no query.
 */
export const sentAs = (request: {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly source: string;
}): string | null =>
  request.method === "POST" &&
  request.path === `/${request.source}` &&
  request.query === ""
    ? null
    : `It is sent as POST /${request.source}, with no query, as every test event is.`;
