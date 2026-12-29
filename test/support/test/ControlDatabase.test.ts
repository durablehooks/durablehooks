/** Changing a control database that a running stack may be writing to. */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeIn } from "../ControlDatabase.ts";

let folder: string;
let control: string;
let ledger: string;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "durablehooks-control-"));
  control = join(folder, "control.sqlite");
  ledger = join(folder, "ledger.sqlite");
  using db = new Database(control);
  db.run("create table member (id text)");
  db.run("insert into member values ('one'), ('two')");
  using other = new Database(ledger);
  other.run("create table entry (id text)");
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a locked database is an error of its own, not a row that is missing", () => {
  using writer = new Database(control);
  writer.run("begin immediate");

  expect(() =>
    changeIn([ledger, control], "delete from member where id = ?", ["one"], 0),
  ).toThrow("database is locked");
  writer.run("rollback");
});

test("changes the database that has the table, and passes over the other", () => {
  const statement = "delete from member where id = ?";

  expect(changeIn([ledger, control], statement, ["one"])).toBe(1);
  expect(() => changeIn([ledger, control], statement, ["one"])).toThrow(
    "Nothing in the control database matched",
  );
});
