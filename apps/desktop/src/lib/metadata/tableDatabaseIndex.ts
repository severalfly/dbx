/**
 * 「自动切库」库→表反向索引：按连接持久化 `database → tables` 的映射，
 * 供 SQL 执行前判断目标表是否位于当前库之外。
 *
 * 数据来自表列表加载路径的增量合并（union），全量刷新时整体替换；
 * 索引只是提示，允许过期——执行报「表不存在」时有错误驱动的兜底。
 */

export const TABLE_DATABASE_INDEX_CACHE_VERSION = "table-db-index-v1";

/** 单库表数量上限，防止异常连接把索引撑爆。 */
const MAX_TABLES_PER_DATABASE = 50_000;

export interface TableDatabaseIndexScopeState {
  /** 数据库原名（大小写保留）。 */
  database: string;
  /** 表名集合（小写存储，MySQL 系匹配不区分大小写）。 */
  tables: Set<string>;
  /** 是否为全量列表（vs 分页/搜索的增量合并）。 */
  complete: boolean;
  updatedAt: string;
}

/** 内存态：database（小写）→ scope。 */
export type TableDatabaseIndexState = Map<string, TableDatabaseIndexScopeState>;

interface TableDatabaseIndexEnvelope {
  version: 1;
  updatedAt: string;
  databases: Array<{ database: string; tables: string[]; complete: boolean; updatedAt: string }>;
}

export function createTableDatabaseIndexState(): TableDatabaseIndexState {
  return new Map();
}

export function encodeTableDatabaseIndex(state: TableDatabaseIndexState, now = new Date()): TableDatabaseIndexEnvelope {
  return {
    version: 1,
    updatedAt: now.toISOString(),
    databases: [...state.values()].map((scope) => ({
      database: scope.database,
      tables: [...scope.tables],
      complete: scope.complete,
      updatedAt: scope.updatedAt,
    })),
  };
}

export function decodeTableDatabaseIndex(payload: unknown): TableDatabaseIndexState | null {
  if (!payload || typeof payload !== "object") return null;
  const envelope = payload as Partial<TableDatabaseIndexEnvelope>;
  if (envelope.version !== 1 || !Array.isArray(envelope.databases)) return null;
  const state = createTableDatabaseIndexState();
  for (const entry of envelope.databases) {
    if (!entry || typeof entry !== "object") continue;
    const { database, tables, complete, updatedAt } = entry as Partial<TableDatabaseIndexEnvelope["databases"][number]>;
    if (typeof database !== "string" || !database || !Array.isArray(tables)) continue;
    state.set(database.toLowerCase(), {
      database,
      tables: new Set(tables.filter((table): table is string => typeof table === "string" && !!table).map((table) => table.toLowerCase())),
      complete: complete === true,
      updatedAt: typeof updatedAt === "string" ? updatedAt : "",
    });
  }
  return state;
}

/**
 * 合并一批表名到索引。`complete: true` 表示这是该库的全量列表，整体替换；
 * 否则做增量 union（分页加载 / 搜索结果都属于这类）。
 */
export function mergeTablesIntoIndex(state: TableDatabaseIndexState, database: string, tables: readonly string[], complete: boolean, now = new Date()): boolean {
  const key = database.toLowerCase();
  const existing = state.get(key);
  if (existing?.complete && !complete && tables.every((table) => existing.tables.has(table.toLowerCase()))) {
    return false;
  }
  const next: TableDatabaseIndexScopeState = existing && !complete
    ? { ...existing, tables: new Set(existing.tables) }
    : { database, tables: new Set(), complete, updatedAt: "" };
  let changed = complete;
  for (const table of tables) {
    if (next.tables.size >= MAX_TABLES_PER_DATABASE) break;
    const normalized = table.toLowerCase();
    if (!next.tables.has(normalized)) {
      next.tables.add(normalized);
      changed = true;
    }
  }
  if (!changed && existing) return false;
  next.updatedAt = now.toISOString();
  state.set(key, next);
  return true;
}

/** 查找包含指定表的库（返回库原名，按库名排序）。 */
export function databasesContainingTable(state: TableDatabaseIndexState, table: string): string[] {
  const normalized = table.toLowerCase();
  const matches: string[] = [];
  for (const scope of state.values()) {
    if (scope.tables.has(normalized)) matches.push(scope.database);
  }
  return matches.sort((a, b) => a.localeCompare(b));
}

/** 索引中该库是否已收录指定表。 */
export function indexHasTable(state: TableDatabaseIndexState, database: string, table: string): boolean {
  return state.get(database.toLowerCase())?.tables.has(table.toLowerCase()) === true;
}
