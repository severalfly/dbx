import { describe, expect, it } from "vitest";
import {
  decideAutoDatabaseSwitch,
  isTableNotFoundError,
  supportsAutoDatabaseSwitch,
  tableNameFromNotFoundError,
  type StatementTableRefs,
} from "@/lib/sql/autoDatabaseSwitch";

function statement(tables: Array<{ database?: string | null; table: string }>, kind = "select"): StatementTableRefs {
  return { statementIndex: 0, kind, tables };
}

describe("supportsAutoDatabaseSwitch", () => {
  it("仅 MySQL 系方言", () => {
    expect(supportsAutoDatabaseSwitch("mysql")).toBe(true);
    expect(supportsAutoDatabaseSwitch("doris")).toBe(true);
    expect(supportsAutoDatabaseSwitch("starrocks")).toBe(true);
    expect(supportsAutoDatabaseSwitch("postgres")).toBe(false);
    expect(supportsAutoDatabaseSwitch("sqlserver")).toBe(false);
    expect(supportsAutoDatabaseSwitch(undefined)).toBe(false);
  });
});

describe("decideAutoDatabaseSwitch", () => {
  const baseOptions = {
    currentDatabase: "db1",
    transactionActive: false,
    lookup: () => [] as string[],
  };

  it("带限定名且唯一 → 切换到限定库", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "db2", table: "orders" }])],
    });
    expect(decision).toEqual({ action: "switch", database: "db2", tables: ["orders"] });
  });

  it("限定名就是当前库 → 不动", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "db1", table: "orders" }])],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("限定名指向多个不同库 → 不动", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "db2", table: "a" }, { database: "db3", table: "b" }])],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("限定名大小写不敏感", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "DB1", table: "orders" }])],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("裸表当前库有 → 不动", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ table: "orders" }])],
      lookup: () => ["db1", "db2"],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("裸表唯一他库有 → 切库", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ table: "orders" }])],
      lookup: (table) => (table === "orders" ? ["db2"] : []),
    });
    expect(decision).toEqual({ action: "switch", database: "db2", tables: ["orders"] });
  });

  it("裸表多库都有（当前库除外）→ 不动", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ table: "orders" }])],
      lookup: () => ["db2", "db3"],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("裸表索引都没有（可能是新表）→ 不动", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ table: "new_table" }])],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("限定名与裸表混合 → 限定名优先", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "db2", table: "a" }, { table: "b" }])],
    });
    expect(decision.action).toBe("switch");
    if (decision.action === "switch") expect(decision.database).toBe("db2");
  });

  it("事务中不切", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      transactionActive: true,
      statements: [statement([{ database: "db2", table: "a" }])],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("未选库（连接级执行）：裸表唯一命中 → 切库", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      currentDatabase: "",
      statements: [statement([{ table: "orders" }])],
      lookup: (table) => (table === "orders" ? ["db2"] : []),
    });
    expect(decision).toEqual({ action: "switch", database: "db2", tables: ["orders"] });
  });

  it("未选库（连接级执行）：带限定名 → 切到限定库", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      currentDatabase: "",
      statements: [statement([{ database: "db2", table: "orders" }])],
    });
    expect(decision.action).toBe("switch");
    if (decision.action === "switch") expect(decision.database).toBe("db2");
  });

  it("未选库（连接级执行）：索引无命中 → 不动（按原样执行，由服务端报错）", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      currentDatabase: "",
      statements: [statement([{ table: "unknown_table" }])],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("DDL 语句不参与切换", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "db2", table: "t" }], "ddl")],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("批次混入 DDL → 不切", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [statement([{ database: "db2", table: "a" }]), statement([{ database: "db2", table: "t" }], "ddl")],
    });
    expect(decision).toEqual({ action: "none" });
  });

  it("多条语句同库 → 切库", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [
        { statementIndex: 0, kind: "select", tables: [{ database: "db2", table: "a" }] },
        { statementIndex: 1, kind: "select", tables: [{ database: "db2", table: "b" }] },
      ],
    });
    expect(decision).toEqual({ action: "switch", database: "db2", tables: ["a", "b"] });
  });

  it("多条语句命中不同库 → 拒绝", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [
        { statementIndex: 0, kind: "select", tables: [{ database: "db2", table: "a" }] },
        { statementIndex: 1, kind: "select", tables: [{ database: "db3", table: "b" }] },
      ],
    });
    expect(decision).toEqual({ action: "abort", reason: "cross-database-batch" });
  });

  it("一条切库一条按当前库 → 拒绝", () => {
    const decision = decideAutoDatabaseSwitch({
      ...baseOptions,
      statements: [
        { statementIndex: 0, kind: "select", tables: [{ database: "db2", table: "a" }] },
        { statementIndex: 1, kind: "select", tables: [{ table: "unindexed" }] },
      ],
    });
    expect(decision).toEqual({ action: "abort", reason: "cross-database-batch" });
  });
});

describe("tableNameFromNotFoundError", () => {
  it("MySQL 1146", () => {
    expect(tableNameFromNotFoundError("Table 'gtgj.order_12306_pay' doesn't exist")).toBe("order_12306_pay");
  });
  it("does not exist 形式", () => {
    expect(tableNameFromNotFoundError("Table 'sessions' does not exist")).toBe("sessions");
  });
  it("no such table 形式", () => {
    expect(tableNameFromNotFoundError("no such table: db1.logs")).toBe("logs");
  });
  it("非表不存在错误 → undefined", () => {
    expect(tableNameFromNotFoundError("Access denied for user")).toBeUndefined();
    expect(isTableNotFoundError("syntax error near 'SELEC'")).toBe(false);
  });
});
