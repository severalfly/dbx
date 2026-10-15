import { describe, expect, it } from "vitest";
import {
  createTableDatabaseIndexState,
  databasesContainingTable,
  decodeTableDatabaseIndex,
  encodeTableDatabaseIndex,
  indexHasTable,
  mergeTablesIntoIndex,
} from "@/lib/metadata/tableDatabaseIndex";

describe("mergeTablesIntoIndex", () => {
  it("增量 union 合并", () => {
    const state = createTableDatabaseIndexState();
    expect(mergeTablesIntoIndex(state, "gtgj", ["orders", "users"], false)).toBe(true);
    expect(mergeTablesIntoIndex(state, "gtgj", ["logs"], false)).toBe(true);
    expect(databasesContainingTable(state, "orders")).toEqual(["gtgj"]);
    expect(databasesContainingTable(state, "logs")).toEqual(["gtgj"]);
  });

  it("重复合并无变化时返回 false", () => {
    const state = createTableDatabaseIndexState();
    mergeTablesIntoIndex(state, "gtgj", ["orders"], false);
    expect(mergeTablesIntoIndex(state, "gtgj", ["orders"], false)).toBe(false);
  });

  it("complete 全量替换该库表集合", () => {
    const state = createTableDatabaseIndexState();
    mergeTablesIntoIndex(state, "gtgj", ["orders", "dropped_table"], false);
    mergeTablesIntoIndex(state, "gtgj", ["orders"], true);
    expect(databasesContainingTable(state, "dropped_table")).toEqual([]);
    expect(databasesContainingTable(state, "orders")).toEqual(["gtgj"]);
  });

  it("表名匹配大小写不敏感，库名保留原样", () => {
    const state = createTableDatabaseIndexState();
    mergeTablesIntoIndex(state, "GTGJ", ["Order_12306_Pay"], false);
    expect(databasesContainingTable(state, "order_12306_pay")).toEqual(["GTGJ"]);
    expect(indexHasTable(state, "gtgj", "ORDER_12306_PAY")).toBe(true);
  });

  it("多库同名表都能命中", () => {
    const state = createTableDatabaseIndexState();
    mergeTablesIntoIndex(state, "db1", ["t"], false);
    mergeTablesIntoIndex(state, "db2", ["t"], false);
    expect(databasesContainingTable(state, "t")).toEqual(["db1", "db2"]);
  });
});

describe("encode/decode 往返", () => {
  it("持久化结构可完整还原", () => {
    const state = createTableDatabaseIndexState();
    mergeTablesIntoIndex(state, "gtgj", ["orders", "users"], false);
    mergeTablesIntoIndex(state, "sys", ["config"], true);
    const decoded = decodeTableDatabaseIndex(JSON.parse(JSON.stringify(encodeTableDatabaseIndex(state))));
    expect(decoded).not.toBeNull();
    expect(databasesContainingTable(decoded!, "orders")).toEqual(["gtgj"]);
    expect(databasesContainingTable(decoded!, "config")).toEqual(["sys"]);
    expect(decoded!.get("sys")?.complete).toBe(true);
  });

  it("非法 payload 返回 null / 跳过坏条目", () => {
    expect(decodeTableDatabaseIndex(null)).toBeNull();
    expect(decodeTableDatabaseIndex({ version: 2, databases: [] })).toBeNull();
    const decoded = decodeTableDatabaseIndex({ version: 1, databases: [{ database: "ok", tables: ["t"], complete: false, updatedAt: "" }, { bad: true }] });
    expect(decoded).not.toBeNull();
    expect(databasesContainingTable(decoded!, "t")).toEqual(["ok"]);
  });
});
