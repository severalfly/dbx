/**
 * 「自动切库」执行前判定：根据 SQL 提取出的表引用 + 本地库→表索引，
 * 决定本次执行应当切换到哪个库（或保持不变 / 拒绝执行）。
 *
 * 判定规则（仅 MySQL 系方言）：
 * - 语句带 `db.table` 限定名且唯一 → 以限定名为准（用户显式意图优先）。
 * - 裸表名查索引：当前库有 → 不动；唯一他库有 → 切到该库；
 *   多库都有 / 索引都没有 → 不动（有歧义时不猜）。
 * - DDL（CREATE/ALTER/DROP…）、USE、事务进行中不参与切换。
 * - 一次执行的多条语句必须解析到同一个目标库，否则拒绝执行并提示拆开。
 */

import type { DatabaseType } from "@/types/database";

/** 与 `extract_sql_table_refs` 返回结构对应。 */
export interface SqlTableRef {
  database?: string | null;
  table: string;
}

export interface StatementTableRefs {
  statementIndex: number;
  /** select / insert / update / delete / ddl / use / other。 */
  kind: string;
  tables: SqlTableRef[];
}

export interface ExtractSqlTableRefsResult {
  statements: StatementTableRefs[];
}

/** MySQL 系（database == schema，且 USE 会切换会话库）的方言集合。 */
const AUTO_DATABASE_SWITCH_DIALECTS: ReadonlySet<string> = new Set(["mysql", "doris", "starrocks", "goldendb", "gbase", "manticoresearch"]);

export function supportsAutoDatabaseSwitch(databaseType: DatabaseType | string | null | undefined): boolean {
  return !!databaseType && AUTO_DATABASE_SWITCH_DIALECTS.has(databaseType);
}

export type AutoDatabaseSwitchDecision =
  | { action: "none" }
  | { action: "switch"; database: string; tables: string[] }
  | { action: "abort"; reason: "cross-database-batch" };

const SWITCHABLE_KINDS: ReadonlySet<string> = new Set(["select", "insert", "update", "delete"]);

interface ResolveStatementOptions {
  statement: StatementTableRefs;
  currentDatabase: string;
  /** 查索引：返回包含该表的库名列表（含当前库，大小写已归一）。 */
  lookup: (table: string) => string[];
}

/**
 * 解析单条语句的目标库。返回 undefined 表示「按当前库执行」
 * （无表、有歧义、或目标就是当前库）。
 */
function resolveStatementDatabase(options: ResolveStatementOptions): { database?: string; tables: string[] } {
  const { statement, currentDatabase, lookup } = options;
  const current = currentDatabase.toLowerCase();
  const tables = statement.tables;

  // 显式限定名优先：所有限定库必须一致，否则有歧义不动。
  const qualifiedDatabases = [...new Set(tables.filter((ref) => !!ref.database).map((ref) => ref.database!.toLowerCase()))];
  if (qualifiedDatabases.length > 1) return { tables: [] };
  if (qualifiedDatabases.length === 1) {
    const database = qualifiedDatabases[0]!;
    return database === current ? { tables: [] } : { database, tables: tables.map((ref) => ref.table) };
  }

  const bareTables = tables.filter((ref) => !ref.database).map((ref) => ref.table);
  if (bareTables.length === 0) return { tables: [] };

  // 当前库已收录任一裸表 → 不动（当前库优先）。
  const hitsByTable = bareTables.map((table) => lookup(table));
  if (hitsByTable.some((hits) => hits.some((hit) => hit.toLowerCase() === current))) {
    return { tables: [] };
  }

  // 所有裸表都指向同一个他库（且该库唯一）→ 切库。
  const candidateDatabases = new Set<string>();
  for (const hits of hitsByTable) {
    for (const hit of hits) {
      if (hit.toLowerCase() !== current) candidateDatabases.add(hit);
    }
  }
  if (candidateDatabases.size !== 1) return { tables: [] };
  // 只切换「至少一张裸表命中该候选库」的情形；全部未收录（可能是新表）不动。
  const candidate = [...candidateDatabases][0]!;
  const anyHit = hitsByTable.some((hits) => hits.some((hit) => hit === candidate));
  return anyHit ? { database: candidate, tables: bareTables } : { tables: [] };
}

export function decideAutoDatabaseSwitch(options: {
  statements: StatementTableRefs[];
  /** 当前库；连接级执行（未选库）时传空串，此时任何唯一命中都视为「不在当前库」。 */
  currentDatabase: string;
  transactionActive: boolean;
  lookup: (table: string) => string[];
}): AutoDatabaseSwitchDecision {
  const { statements, currentDatabase, transactionActive, lookup } = options;
  if (transactionActive) return { action: "none" };

  const switchTargets = new Map<string, string[]>();
  let sawSwitchableStatement = false;
  for (const statement of statements) {
    if (!SWITCHABLE_KINDS.has(statement.kind)) {
      // 批次里含 DDL/USE/其他语句时不做切换（CREATE 的目标库由用户上下文决定）。
      if (statements.some((item) => SWITCHABLE_KINDS.has(item.kind))) return { action: "none" };
      continue;
    }
    sawSwitchableStatement = true;
    const resolved = resolveStatementDatabase({ statement, currentDatabase, lookup });
    if (!resolved.database) {
      // 该语句按当前库执行：若其它语句要切库，批次目标不一致 → 拒绝。
      if (switchTargets.size > 0) return { action: "abort", reason: "cross-database-batch" };
      continue;
    }
    const existing = [...switchTargets.keys()];
    if (existing.length > 0 && existing[0] !== resolved.database) {
      return { action: "abort", reason: "cross-database-batch" };
    }
    switchTargets.set(resolved.database, [...new Set([...(switchTargets.get(resolved.database) ?? []), ...resolved.tables])]);
  }

  if (!sawSwitchableStatement || switchTargets.size !== 1) return { action: "none" };
  const [[database, tables]] = [...switchTargets.entries()];
  return { action: "switch", database, tables };
}

/** MySQL 1146 / Doris 等「表不存在」错误里提取表名（错误兜底用）。 */
const TABLE_NOT_FOUND_RES = [
  /table\s+'[^']*\.([^']+)'\s+doesn't\s+exist/i,
  /table\s+'([^']+)'\s+does\s+not\s+exist/i,
  /unknown\s+table\s+'([^']+)'/i,
  /no\s+such\s+table[:\s]+([^\s]+)/i,
];

export function tableNameFromNotFoundError(message: string): string | undefined {
  for (const pattern of TABLE_NOT_FOUND_RES) {
    const match = pattern.exec(message);
    if (match?.[1]) {
      // 去掉可能残留的库名前缀，只留表名。
      const name = match[1];
      const dot = name.lastIndexOf(".");
      return dot >= 0 ? name.slice(dot + 1) : name;
    }
  }
  return undefined;
}

export function isTableNotFoundError(message: string): boolean {
  return tableNameFromNotFoundError(message) !== undefined;
}
