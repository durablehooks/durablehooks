/** Run the Worker's SQL in memory for the local preview and Bun tests.
 * A D1 batch commits its writes together, even when requests interleave. */
import { readFileSync } from "node:fs";
import { Database } from "bun:sqlite";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

export function testDb() {
  const db = new Database(":memory:");
  db.run(schema);
  return {
    prepare(sql) {
      const query = db.query(sql);
      return {
        bind(...values) {
          if (values.includes(undefined))
            throw new TypeError("D1 cannot bind undefined");
          return {
            first: async () => query.get(...values) ?? null,
            run: () => query.run(...values),
          };
        },
      };
    },
    batch: async (statements) =>
      db.transaction(() => statements.map((statement) => statement.run()))(),
    close: () => db.close(),
  };
}
