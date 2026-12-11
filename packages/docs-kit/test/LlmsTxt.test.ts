/** `llms.txt`: the site's contents, as the format lays them out. */
import { expect, test } from "bun:test";
import { llmsTxt } from "../src/LlmsTxt.ts";
import { manifest } from "./fixtures.ts";

test("lists every page under its group, with what it is about", () => {
  expect(llmsTxt(manifest)).toBe(
    [
      "# Kit",
      "",
      "> A site for the tests.",
      "",
      "## Start",
      "",
      "- [Welcome](/docs.md): Where to begin.",
      "- [Setup](/docs/guides/setup.md)",
      "",
      "## Reference",
      "",
      "- [Reference](/docs/reference.md)",
      "",
    ].join("\n"),
  );
});

test("makes the links absolute when told the origin", () => {
  expect(llmsTxt(manifest, { origin: "https://example.com/" })).toContain(
    "- [Setup](https://example.com/docs/guides/setup.md)",
  );
});
