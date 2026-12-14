/** Indent validated JSON without rounding provider IDs, reordering keys or dropping duplicate fields. */
import { Schema } from "effect";

const json = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export const formattedBody = (body: string): string | undefined => {
  if (json(body)._tag === "None") return undefined;
  let depth = 0;
  let result = "";
  const newline = () => "\n" + "  ".repeat(depth);
  for (const [token] of body.matchAll(/"(?:[^"\\]|\\.)*"|[^\s]/g)) {
    switch (token) {
      case "{":
      case "[":
        if (++depth > 64) return undefined;
        result += token + newline();
        break;
      case "}":
      case "]":
        depth--;
        result += newline() + token;
        break;
      case ",":
        result += token + newline();
        break;
      case ":":
        result += ": ";
        break;
      default:
        result += token;
    }
    if (result.length > 262144) return undefined;
  }
  return result;
};
