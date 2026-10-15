//! 「自动切库」表引用提取：解析一条（或一组）SQL 语句，返回每条语句引用到的
//! 物理表（含 `db.table` 限定名中的库名），供前端在执行前判断目标表是否位于
//! 当前选中的数据库，从而自动切换到正确的库执行。
//!
//! 解析基于 sqlparser 的 AST visitor（`visit_relations`），天然覆盖
//! SELECT（含 JOIN / 子查询）/ INSERT / UPDATE / DELETE / DDL 的目标表。
//! CTE 别名会被过滤掉（单段裸名命中任一 CTE 名时不计为物理表）。
//! `USE db` 语句不产出表引用（切库由既有 USE 流程处理）。

use core::ops::ControlFlow;
use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use sqlparser::ast::{
    visit_expressions, visit_relations, Expr, ObjectName, Query, Select, SetExpr, Statement, TableFactor,
    TableWithJoins,
};
use sqlparser::dialect::{GenericDialect, MySqlDialect};
use sqlparser::parser::Parser;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlTableRef {
    /// `db.table` 限定名中的库名（MySQL 系：database == schema）。裸表名为 None。
    pub database: Option<String>,
    /// 表名（最后一段）。
    pub table: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatementTableRefs {
    /// 语句在输入中的序号（从 0 开始）。
    pub statement_index: usize,
    /// 语句类别：select / insert / update / delete / ddl / use / other。
    pub kind: String,
    /// 该语句引用到的物理表（去重后）。
    pub tables: Vec<SqlTableRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractTableRefsResult {
    pub statements: Vec<StatementTableRefs>,
}

fn parse_statements(sql: &str, database_type: Option<&str>) -> Result<Vec<Statement>, String> {
    let normalized = match database_type.unwrap_or("generic").to_ascii_lowercase().as_str() {
        "mysql" | "mariadb" | "doris" | "starrocks" | "manticoresearch" | "oceanbase" | "tidb" | "goldendb"
        | "gbase" => "mysql",
        _ => "generic",
    };
    let parsed = match normalized {
        "mysql" => Parser::parse_sql(&MySqlDialect {}, sql),
        _ => Parser::parse_sql(&GenericDialect {}, sql),
    };
    parsed.map_err(|error| format!("Failed to parse the statement: {error}"))
}

fn statement_kind(statement: &Statement) -> &'static str {
    match statement {
        Statement::Query(_) => "select",
        Statement::Insert(_) => "insert",
        Statement::Update(_) => "update",
        Statement::Delete(_) => "delete",
        Statement::Use(_) => "use",
        Statement::CreateTable(_)
        | Statement::AlterTable(_)
        | Statement::Drop { .. }
        | Statement::CreateIndex(_)
        | Statement::CreateView(_)
        | Statement::Truncate(_)
        | Statement::RenameTable(_)
        | Statement::AlterIndex { .. }
        | Statement::DropFunction(_)
        | Statement::DropProcedure { .. }
        | Statement::CreateFunction(_)
        | Statement::CreateProcedure { .. } => "ddl",
        _ => "other",
    }
}

/// 收集语句内所有层级 Query 声明的 CTE 名（小写），用于过滤 CTE 引用。
/// 收集范围覆盖标量子查询（WHERE/SELECT 内）与 FROM 派生表内声明的 CTE；
/// 宁可多过滤，也不把 CTE 误报为物理表。
fn collect_cte_names(statement: &Statement, names: &mut HashSet<String>) {
    fn visit_query(query: &Query, names: &mut HashSet<String>) {
        if let Some(with) = &query.with {
            for cte in &with.cte_tables {
                names.insert(cte.alias.name.value.to_ascii_lowercase());
                visit_query(&cte.query, names);
            }
        }
        visit_set_expr(&query.body, names);
        // 标量子查询里的 CTE（WHERE / SELECT / HAVING 等表达式内）。
        let _ = visit_expressions(query, |expr| {
            match expr {
                Expr::Subquery(subquery)
                | Expr::Exists { subquery, .. }
                | Expr::InSubquery { subquery, .. } => visit_query(subquery, names),
                _ => {}
            }
            ControlFlow::<()>::Continue(())
        });
    }

    fn visit_set_expr(set_expr: &SetExpr, names: &mut HashSet<String>) {
        match set_expr {
            SetExpr::Select(select) => visit_select(select, names),
            SetExpr::Query(query) => visit_query(query, names),
            SetExpr::SetOperation { left, right, .. } => {
                visit_set_expr(left, names);
                visit_set_expr(right, names);
            }
            _ => {}
        }
    }

    fn visit_select(select: &Select, names: &mut HashSet<String>) {
        for table in &select.from {
            visit_table_with_joins(table, names);
        }
    }

    fn visit_table_with_joins(table: &TableWithJoins, names: &mut HashSet<String>) {
        visit_table_factor(&table.relation, names);
        for join in &table.joins {
            visit_table_factor(&join.relation, names);
        }
    }

    fn visit_table_factor(factor: &TableFactor, names: &mut HashSet<String>) {
        match factor {
            TableFactor::Derived { subquery, .. } => visit_query(subquery, names),
            TableFactor::NestedJoin { table_with_joins, .. } => visit_table_with_joins(table_with_joins, names),
            _ => {}
        }
    }

    match statement {
        Statement::Query(query) => visit_query(query, names),
        Statement::Insert(insert) => {
            if let Some(source) = &insert.source {
                visit_query(source, names);
            }
        }
        Statement::Update(update) => {
            if let Some(from) = &update.from {
                match from {
                    sqlparser::ast::UpdateTableFromKind::BeforeSet(tables)
                    | sqlparser::ast::UpdateTableFromKind::AfterSet(tables) => {
                        for table in tables {
                            visit_table_with_joins(table, names);
                        }
                    }
                }
            }
        }
        Statement::Delete(delete) => {
            let tables = match &delete.from {
                sqlparser::ast::FromTable::WithFromKeyword(tables)
                | sqlparser::ast::FromTable::WithoutKeyword(tables) => tables,
            };
            for table in tables {
                visit_table_with_joins(table, names);
            }
        }
        _ => {}
    }
}

fn table_ref_from_name(name: &ObjectName, cte_names: &HashSet<String>) -> Option<SqlTableRef> {
    let parts: Vec<String> =
        name.0.iter().filter_map(|part| part.as_ident().map(|ident| ident.value.clone())).collect();
    if parts.is_empty() {
        return None;
    }
    // CTE 引用：单段裸名且命中 CTE 名 → 不是物理表。
    if parts.len() == 1 && cte_names.contains(&parts[0].to_ascii_lowercase()) {
        return None;
    }
    let table = parts.last()?.clone();
    // MySQL 系：`db.table`（2 段）或 `catalog.db.table`（3 段）的倒数第二段视为库名。
    let database = if parts.len() >= 2 { parts.get(parts.len() - 2).cloned() } else { None };
    Some(SqlTableRef { database, table })
}

pub fn extract_table_refs(sql: &str, database_type: Option<&str>) -> Result<ExtractTableRefsResult, String> {
    let parsed = parse_statements(sql, database_type)?;
    let mut statements = Vec::with_capacity(parsed.len());
    for (index, statement) in parsed.iter().enumerate() {
        let kind = statement_kind(statement);
        let mut cte_names = HashSet::new();
        collect_cte_names(statement, &mut cte_names);

        let mut tables: Vec<SqlTableRef> = Vec::new();
        if kind != "use" {
            let _ = visit_relations(statement, |name| {
                if let Some(table_ref) = table_ref_from_name(name, &cte_names) {
                    tables.push(table_ref);
                }
                ControlFlow::<()>::Continue(())
            });
        }
        // 按（库名, 表名）去重，保持出现顺序。
        let mut seen = HashSet::new();
        tables.retain(|table_ref| {
            seen.insert((
                table_ref.database.as_deref().unwrap_or_default().to_ascii_lowercase(),
                table_ref.table.to_ascii_lowercase(),
            ))
        });

        statements.push(StatementTableRefs { statement_index: index, kind: kind.to_string(), tables });
    }
    Ok(ExtractTableRefsResult { statements })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extract(sql: &str) -> ExtractTableRefsResult {
        extract_table_refs(sql, Some("mysql")).unwrap()
    }

    #[test]
    fn select_with_bare_and_qualified_tables() {
        let result = extract("SELECT * FROM orders o JOIN gtgj.users u ON o.uid = u.id");
        assert_eq!(result.statements.len(), 1);
        assert_eq!(result.statements[0].kind, "select");
        let tables = &result.statements[0].tables;
        assert_eq!(tables.len(), 2);
        assert_eq!(tables[0], SqlTableRef { database: None, table: "orders".to_string() });
        assert_eq!(tables[1], SqlTableRef { database: Some("gtgj".to_string()), table: "users".to_string() });
    }

    #[test]
    fn select_with_subquery() {
        let result = extract("SELECT * FROM a WHERE id IN (SELECT id FROM db2.b)");
        let tables = &result.statements[0].tables;
        assert_eq!(tables.len(), 2);
        assert!(tables.contains(&SqlTableRef { database: None, table: "a".to_string() }));
        assert!(tables.contains(&SqlTableRef { database: Some("db2".to_string()), table: "b".to_string() }));
    }

    #[test]
    fn cte_reference_is_filtered() {
        let result = extract("WITH c AS (SELECT * FROM real_table) SELECT * FROM c");
        let tables = &result.statements[0].tables;
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].table, "real_table");
    }

    #[test]
    fn cte_in_derived_table_is_filtered() {
        let result = extract("SELECT * FROM (WITH d AS (SELECT * FROM t1) SELECT * FROM d) x");
        let tables = &result.statements[0].tables;
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].table, "t1");
    }

    #[test]
    fn qualified_cte_shadow_still_counts() {
        // 带库名限定的两段名即使末段与 CTE 同名，也视为物理表。
        let result = extract("WITH c AS (SELECT 1) SELECT * FROM db1.c");
        let tables = &result.statements[0].tables;
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].database.as_deref(), Some("db1"));
    }

    #[test]
    fn dml_kinds_and_targets() {
        let update = extract("UPDATE db1.orders SET x = 1 WHERE id = 2");
        assert_eq!(update.statements[0].kind, "update");
        assert_eq!(
            update.statements[0].tables[0],
            SqlTableRef { database: Some("db1".to_string()), table: "orders".to_string() }
        );

        let insert = extract("INSERT INTO logs (id) VALUES (1)");
        assert_eq!(insert.statements[0].kind, "insert");
        assert_eq!(insert.statements[0].tables[0].table, "logs");

        let delete = extract("DELETE FROM sessions WHERE id = 1");
        assert_eq!(delete.statements[0].kind, "delete");
        assert_eq!(delete.statements[0].tables[0].table, "sessions");
    }

    #[test]
    fn ddl_marked_as_ddl() {
        let result = extract("CREATE TABLE db1.t (id INT)");
        assert_eq!(result.statements[0].kind, "ddl");
    }

    #[test]
    fn use_statement_yields_no_tables() {
        let result = extract("USE gtgj");
        assert_eq!(result.statements[0].kind, "use");
        assert!(result.statements[0].tables.is_empty());
    }

    #[test]
    fn multiple_statements_tracked_separately() {
        let result = extract("SELECT * FROM a; SELECT * FROM db2.b");
        assert_eq!(result.statements.len(), 2);
        assert_eq!(result.statements[0].statement_index, 0);
        assert_eq!(result.statements[1].statement_index, 1);
        assert_eq!(result.statements[1].tables[0].database.as_deref(), Some("db2"));
    }

    #[test]
    fn duplicate_tables_deduplicated() {
        let result = extract("SELECT * FROM a x JOIN a y ON x.id = y.id");
        assert_eq!(result.statements[0].tables.len(), 1);
    }

    #[test]
    fn backtick_quoted_names() {
        let result = extract("SELECT * FROM `gtgj`.`order_12306_pay`");
        assert_eq!(
            result.statements[0].tables[0],
            SqlTableRef { database: Some("gtgj".to_string()), table: "order_12306_pay".to_string() }
        );
    }

    #[test]
    fn parse_error_propagates() {
        assert!(extract_table_refs("SELEC FROM", Some("mysql")).is_err());
    }
}
