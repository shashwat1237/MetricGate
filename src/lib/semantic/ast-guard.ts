import { Parser, type AST } from "node-sql-parser";

export const DEFAULT_ALLOWED_WAREHOUSE_TABLES = [
  "warehouse.customers",
  "warehouse.subscriptions",
  "warehouse.invoices",
  "warehouse.refunds",
] as const;

const DANGEROUS_FUNCTIONS = new Set([
  "pg_sleep",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "lo_import",
  "lo_export",
  "lo_get",
  "lo_put",
  "dblink",
  "dblink_exec",
  "dblink_connect",
  "set_config",
  "current_setting",
  "txid_current",
  "pg_current_xact_id",
  "pg_terminate_backend",
  "pg_cancel_backend",
  "query_to_xml",
  "pg_advisory_lock",
  "pg_try_advisory_lock",
  "inet_server_addr",
  "inet_client_addr",
]);

const FORBIDDEN_STATEMENT_TYPES = new Set([
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "create",
  "truncate",
  "grant",
  "revoke",
  "copy",
  "call",
  "replace",
  "set",
  "use",
]);

export class SqlSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlSecurityError";
  }
}

export interface AstGuardResult {
  safe: true;
  tablesReferenced: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractFunctionName(fnNode: Record<string, unknown>): string {
  const nameVal = fnNode["name"];
  if (typeof nameVal === "string") {
    return nameVal.toLowerCase();
  }
  if (isRecord(nameVal)) {
    const inner = nameVal["name"];
    if (Array.isArray(inner) && inner.length > 0) {
      const parts: string[] = [];
      for (const item of inner) {
        if (isRecord(item) && typeof item["value"] === "string") {
          parts.push(item["value"].toLowerCase());
        }
      }
      if (parts.length > 0) {
        return parts.join(".");
      }
    }
    if (typeof nameVal["value"] === "string") {
      return nameVal["value"].toLowerCase();
    }
  }
  return "";
}

function collectCteNames(node: unknown, cteNames: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectCteNames(item, cteNames);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }

  const withClause = node["with"];
  if (Array.isArray(withClause)) {
    for (const cte of withClause) {
      if (isRecord(cte)) {
        const cteName = cte["name"];
        if (isRecord(cteName) && typeof cteName["value"] === "string") {
          cteNames.add(cteName["value"].toLowerCase());
        } else if (typeof cteName === "string") {
          cteNames.add(cteName.toLowerCase());
        }
      }
    }
  }

  for (const key of Object.keys(node)) {
    collectCteNames(node[key], cteNames);
  }
}

function walkAndValidateAst(
  node: unknown,
  allowedTables: Set<string>,
  cteNames: Set<string>,
  tablesReferenced: Set<string>
): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      walkAndValidateAst(item, allowedTables, cteNames, tablesReferenced);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }

  const nodeType = node["type"];
  if (typeof nodeType === "string") {
    const normalizedType = nodeType.toLowerCase();
    if (FORBIDDEN_STATEMENT_TYPES.has(normalizedType)) {
      throw new SqlSecurityError(
        `Forbidden SQL statement type detected: ${normalizedType}`
      );
    }
    if (normalizedType === "function" || normalizedType === "aggr_func") {
      const fnName = extractFunctionName(node);
      const bareName = fnName.includes(".") ? fnName.split(".").pop() ?? fnName : fnName;
      if (DANGEROUS_FUNCTIONS.has(fnName) || DANGEROUS_FUNCTIONS.has(bareName)) {
        throw new SqlSecurityError(
          `Forbidden SQL function detected: ${fnName}`
        );
      }
    }
  }

  // Check table references in `from` arrays or objects
  const tableVal = node["table"];
  if (typeof tableVal === "string" && tableVal.length > 0 && "db" in node) {
    const dbVal = typeof node["db"] === "string" ? node["db"] : null;
    const qualified = dbVal
      ? `${dbVal.toLowerCase()}.${tableVal.toLowerCase()}`
      : tableVal.toLowerCase();

    if (dbVal === null && cteNames.has(tableVal.toLowerCase())) {
      // Reference to a CTE defined within this query
    } else if (allowedTables.has(qualified)) {
      tablesReferenced.add(qualified);
    } else {
      throw new SqlSecurityError(
        `Table reference '${qualified}' is not in the allowed warehouse table whitelist`
      );
    }
  }

  for (const key of Object.keys(node)) {
    walkAndValidateAst(node[key], allowedTables, cteNames, tablesReferenced);
  }
}

export function assertSafeReadOnlySql(
  sql: string,
  allowedTables: readonly string[] = DEFAULT_ALLOWED_WAREHOUSE_TABLES
): AstGuardResult {
  const trimmed = sql.trim();
  if (!trimmed) {
    throw new SqlSecurityError("SQL query cannot be empty.");
  }

  // Strip a single trailing semicolon if present, then check for additional semicolons
  const withoutTrailingSemi = trimmed.endsWith(";")
    ? trimmed.slice(0, -1).trim()
    : trimmed;

  if (!withoutTrailingSemi) {
    throw new SqlSecurityError("SQL query cannot be empty.");
  }

  const parser = new Parser();
  let parsed: { tableList: string[]; ast: AST | AST[] };
  try {
    parsed = parser.parse(withoutTrailingSemi, { database: "PostgresQL" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SqlSecurityError(`SQL failed AST parsing: ${message}`);
  }

  if (Array.isArray(parsed.ast)) {
    if (parsed.ast.length !== 1) {
      throw new SqlSecurityError(
        "Multiple SQL statements are forbidden; only a single SELECT query is permitted."
      );
    }
  }

  const rootAst = Array.isArray(parsed.ast) ? parsed.ast[0] : parsed.ast;
  if (!rootAst || rootAst.type !== "select") {
    throw new SqlSecurityError(
      `Only SELECT statements are allowed; got '${rootAst?.type ?? "unknown"}'.`
    );
  }

  const allowedSet = new Set(allowedTables.map((t) => t.toLowerCase()));
  const cteNames = new Set<string>();
  collectCteNames(rootAst, cteNames);

  const tablesReferenced = new Set<string>();
  walkAndValidateAst(rootAst, allowedSet, cteNames, tablesReferenced);

  // Double-check node-sql-parser's tableList output
  for (const entry of parsed.tableList) {
    const parts = entry.split("::");
    const op = (parts[0] ?? "").toLowerCase();
    const schema = (parts[1] ?? "").toLowerCase();
    const table = (parts[2] ?? "").toLowerCase();

    if (op !== "select") {
      throw new SqlSecurityError(
        `Non-SELECT table operation '${op}' on '${schema}.${table}' is forbidden.`
      );
    }

    if (schema === "null" || schema === "") {
      if (!cteNames.has(table)) {
        throw new SqlSecurityError(
          `Unqualified table '${table}' is not a known CTE or whitelisted warehouse table.`
        );
      }
    } else {
      const qualified = `${schema}.${table}`;
      if (!allowedSet.has(qualified)) {
        throw new SqlSecurityError(
          `Table '${qualified}' is outside the allowed warehouse schema.`
        );
      }
      tablesReferenced.add(qualified);
    }
  }

  return {
    safe: true,
    tablesReferenced: Array.from(tablesReferenced).sort(),
  };
}
