/** Names one issue: a destination's failures of one kind, grouped. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("iss");

export const IssueId = prefixed.schema.pipe(Schema.brand("IssueId"));
export type IssueId = typeof IssueId.Type;

export const generate = prefixed.generate(IssueId);
