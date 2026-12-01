/**
 * The search language, as a table: what each text reads as, what is
 * refused and with which term, and that a search written back reads as
 * itself.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import * as SearchQuery from "../src/domain/SearchQuery.ts";

const terms = (text: string) => {
  const read = SearchQuery.parse(text);
  if (Result.isFailure(read)) {
    throw new Error(`refused: ${read.failure.message}`);
  }
  if (read.success === undefined) {
    throw new Error("read as no search");
  }
  return read.success;
};

const refusal = (text: string) => {
  const read = SearchQuery.parse(text);
  if (Result.isSuccess(read)) {
    throw new Error(`read as ${JSON.stringify(read.success)}`);
  }
  return read.failure;
};

describe("SearchQuery.parse", () => {
  test("nothing but spaces is no search", () => {
    expect(SearchQuery.parse("")).toEqual(Result.succeed(undefined));
    expect(SearchQuery.parse("   \t ")).toEqual(Result.succeed(undefined));
  });

  test.each([
    ["invoice", [{ _tag: "Text", text: "invoice" }]],
    ['"card declined"', [{ _tag: "Text", text: "card declined" }]],
    [
      "data.object.amount:1200",
      [{ _tag: "Field", path: "data.object.amount", value: "1200" }],
    ],
    [
      'customer.name:"Acme Inc"',
      [{ _tag: "Field", path: "customer.name", value: "Acme Inc" }],
    ],
    [
      "items[0].id:sku_1",
      [{ _tag: "Field", path: "items[0].id", value: "sku_1" }],
    ],
    [
      "url:https://x.test/a",
      [{ _tag: "Field", path: "url", value: "https://x.test/a" }],
    ],
    [
      "header.X-GitHub-Event:push",
      [{ _tag: "Header", name: "x-github-event", value: "push" }],
    ],
    [
      'header.user-agent:"Stripe/1.0 (+https://stripe.com)"',
      [
        {
          _tag: "Header",
          name: "user-agent",
          value: "Stripe/1.0 (+https://stripe.com)",
        },
      ],
    ],
    [
      '  type:invoice.paid   "evt_1"  header.stripe-signature:t=  ',
      [
        { _tag: "Field", path: "type", value: "invoice.paid" },
        { _tag: "Text", text: "evt_1" },
        { _tag: "Header", name: "stripe-signature", value: "t=" },
      ],
    ],
    ['"a:b"', [{ _tag: "Text", text: "a:b" }]],
    ["100%_off", [{ _tag: "Text", text: "100%_off" }]],
  ])("reads %p", (text, expected) => {
    expect(terms(text)).toEqual(expected as SearchQuery.SearchTerms);
    // What it reads as is a search the object takes.
    expect(Schema.is(SearchQuery.SearchTerms)(terms(text))).toBe(true);
  });

  test.each([
    [":push", ":push", "nothing before its colon"],
    ["type:", "type:", "nothing after its colon"],
    ["a..b:1", "a..b:1", "is not a field's path"],
    ["$.type:x", "$.type:x", "is not a field's path"],
    ["header.:x", "header.:x", "is not a header's name"],
    ['header.a"b:x', 'header.a"b:x', "has a quote inside it"],
    ['ab"c', 'ab"c', "has a quote inside it"],
    ['"open', '"open', "no closing quote"],
    ['type:"open', 'type:"open', "no closing quote"],
    ['""', '""', "searches for nothing"],
    ['"a"b', '"a"b', "goes on after its closing quote"],
    ['type:"a"b', 'type:"a"b', "goes on after its closing quote"],
    ['x type:"a" y:', "y:", "nothing after its colon"],
  ])("refuses %p, naming %p", (text, term, message) => {
    const refused = refusal(text);
    expect(refused.term).toBe(term);
    expect(refused.message).toContain(message);
  });

  test("refuses more terms than a search may have", () => {
    const refused = refusal(
      Array.from({ length: SearchQuery.maxTerms + 1 }, (_, i) => `w${i}`).join(
        " ",
      ),
    );
    expect(refused.term).toBe("");
    expect(refused.message).toContain(`at most ${SearchQuery.maxTerms} terms`);
  });

  test("refuses a search or a term that is too long", () => {
    expect(refusal("a".repeat(SearchQuery.maxLength + 1)).term).toBe("");
    const long = "a".repeat(SearchQuery.maxTermLength + 1);
    expect(refusal(long).message).toContain("longer than a term may be");
    expect(refusal(`type:${long}`).term).toBe(`type:${long}`);
  });

  test.each([
    "invoice",
    '"card declined"',
    'customer.name:"Acme Inc" header.x-github-event:push "a:b" 1200',
  ])("writes %p back as itself", (text) => {
    expect(SearchQuery.formatAll(terms(text))).toBe(text);
    expect(terms(SearchQuery.formatAll(terms(text)))).toEqual(terms(text));
  });
});

describe("a field's value", () => {
  test.each([
    ["1200", 1200],
    ["-3.5", -3.5],
    ["1e3", 1000],
    ["0", 0],
  ])("%p spells the number %p", (value, number) => {
    expect(SearchQuery.numberOf(value)).toBe(number);
  });

  test.each(["01", "1.", ".5", "+1", "0x10", "1_000", "Infinity", "1e999"])(
    "%p spells no number",
    (value) => {
      expect(SearchQuery.numberOf(value)).toBeUndefined();
    },
  );

  test("spells a boolean only as JSON writes one", () => {
    expect(SearchQuery.booleanOf("true")).toBe(true);
    expect(SearchQuery.booleanOf("false")).toBe(false);
    expect(SearchQuery.booleanOf("True")).toBeUndefined();
  });

  test("text is found anywhere, % and _ as themselves", () => {
    expect(SearchQuery.containing("100%_off\\")).toBe("%100\\%\\_off\\\\%");
  });
});
