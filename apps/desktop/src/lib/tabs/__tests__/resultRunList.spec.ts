import { describe, expect, it } from "vitest";
import { filterResultRuns, type ResultRunListEntry } from "../resultRunList";

const entry = (id: string, sequence: number, extra: Partial<ResultRunListEntry> = {}): ResultRunListEntry => ({
  id,
  sequence,
  title: "orders " + sequence,
  active: false,
  pinned: false,
  sql: "select * from orders where id = " + sequence,
  ...extra,
});

const items = [entry("a", 1), entry("b", 2, { title: "users", pinned: true, sql: "select * from users" }), entry("c", 10)];

describe("filterResultRuns", () => {
  it("returns everything for an empty query", () => {
    expect(filterResultRuns(items, "")).toEqual(items);
    expect(filterResultRuns(items, "   ")).toEqual(items);
  });

  it("matches the display name case-insensitively", () => {
    expect(filterResultRuns(items, "USERS").map((item) => item.id)).toEqual(["b"]);
  });

  it("matches the SQL text", () => {
    expect(filterResultRuns(items, "select * from orders").map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("matches the sequence number", () => {
    expect(filterResultRuns(items, "10").map((item) => item.id)).toEqual(["c"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterResultRuns(items, "no-such-result")).toEqual([]);
  });
});
