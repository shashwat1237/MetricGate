import type { Sql, TransactionSql, Row } from "postgres";
import { getWarehouseSql } from "@/db";
import { assertSafeReadOnlySql } from "@/lib/semantic/ast-guard";
import type { SabotageFlags } from "@/lib/semantic/types";
import type { QueryRow } from "@/lib/verifier/types";
import type {
  DateBounds,
  DuplicateKeyStat,
  DuplicateKeyTarget,
  FreshnessStat,
  FreshnessTarget,
  NullRateStat,
  NullRateTarget,
  PrePostJoinStat,
  PrePostJoinTarget,
  QueryExecutionResult,
  WarehouseAdapter,
} from "./adapter";

// PostgreSQL OIDs for numeric types returned by postgres.js
const NUMERIC_OIDS = new Set<number>([
  20, // int8
  21, // int2
  23, // int4
  700, // float4
  701, // float8
  1700, // numeric
]);

function assertSafeIdentifier(ident: string): void {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/.test(ident)) {
    throw new Error(`Unsafe SQL identifier: '${ident}'`);
  }
}

function normalizeCellValue(value: unknown, isNumericCol: boolean): string | number | boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "string") {
    if (isNumericCol) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : value;
    }
    return value;
  }
  return String(value);
}

export class PostgresWarehouseAdapter implements WarehouseAdapter {
  public readonly dialect = "postgresql" as const;
  private readonly sqlClient?: Sql;

  constructor(sqlClient?: Sql) {
    this.sqlClient = sqlClient;
  }

  private getClient(): Sql {
    return this.sqlClient ?? getWarehouseSql();
  }

  private async withReadOnlySabotageTx<T>(
    flags: SabotageFlags,
    fn: (tx: TransactionSql) => Promise<T>
  ): Promise<T> {
    const client = this.getClient();
    const result = await client.begin("read only", async (tx) => {
      await tx`SELECT set_config('statement_timeout', '5000', true)`;
      await tx`SELECT set_config('app.sabotage_chasm', ${flags.chasmTrap ? "on" : "off"}, true)`;
      await tx`SELECT set_config('app.sabotage_dup', ${flags.duplicateWebhook ? "on" : "off"}, true)`;
      await tx`SELECT set_config('app.sabotage_stale', ${flags.staleEtl ? "on" : "off"}, true)`;
      return fn(tx);
    });
    return result as T;
  }

  public async executeReadOnly(
    sqlText: string,
    params: Array<string | number>,
    flags: SabotageFlags
  ): Promise<QueryExecutionResult> {
    assertSafeReadOnlySql(sqlText);
    const started = performance.now();

    const rows = await this.withReadOnlySabotageTx(flags, async (tx) => {
      const rawRows = await tx.unsafe<Row[]>(sqlText, params);
      const numericColNames = new Set<string>();
      for (const col of rawRows.columns ?? []) {
        if (NUMERIC_OIDS.has(col.type)) {
          numericColNames.add(col.name);
        }
      }

      const normalized: QueryRow[] = [];
      for (const raw of rawRows) {
        const out: QueryRow = {};
        for (const [k, v] of Object.entries(raw)) {
          out[k] = normalizeCellValue(v, numericColNames.has(k));
        }
        normalized.push(out);
      }
      return normalized;
    });

    const durationMs = Math.round(performance.now() - started);
    return {
      rows,
      rowCount: rows.length,
      durationMs,
    };
  }

  public async getFreshnessStats(
    targets: FreshnessTarget[],
    flags: SabotageFlags
  ): Promise<FreshnessStat[]> {
    if (targets.length === 0) {
      return [];
    }

    return this.withReadOnlySabotageTx(flags, async (tx) => {
      const stats: FreshnessStat[] = [];
      for (const target of targets) {
        assertSafeIdentifier(target.sqlTable);
        assertSafeIdentifier(target.timestampCol);

        const q = `SELECT MAX(${target.timestampCol}) AS max_ts, EXTRACT(EPOCH FROM (NOW() - MAX(${target.timestampCol}))) / 3600.0 AS lag_hours FROM ${target.sqlTable}`;
        assertSafeReadOnlySql(q);
        const res = await tx.unsafe<Row[]>(q);
        const row = res[0];
        const maxTsRaw = row?.["max_ts"];
        const lagRaw = row?.["lag_hours"];

        const maxUpdatedAt =
          maxTsRaw instanceof Date
            ? maxTsRaw.toISOString()
            : typeof maxTsRaw === "string"
              ? maxTsRaw
              : null;
        const lagHours =
          lagRaw !== null && lagRaw !== undefined
            ? Math.round(Number(lagRaw) * 10) / 10
            : null;

        stats.push({
          modelName: target.modelName,
          sqlTable: target.sqlTable,
          maxUpdatedAt,
          lagHours,
          slaHours: target.slaHours,
        });
      }
      return stats;
    });
  }

  public async getNullRates(
    targets: NullRateTarget[],
    flags: SabotageFlags
  ): Promise<NullRateStat[]> {
    if (targets.length === 0) {
      return [];
    }

    return this.withReadOnlySabotageTx(flags, async (tx) => {
      const stats: NullRateStat[] = [];

      for (const target of targets) {
        assertSafeIdentifier(target.sqlTable);
        assertSafeIdentifier(target.timestampCol);

        for (const col of target.columns) {
          assertSafeIdentifier(col);
          const q = `
            SELECT
              COUNT(CASE WHEN ${target.timestampCol} >= NOW() - INTERVAL '7 days' THEN 1 ELSE NULL END) AS recent_cnt,
              COUNT(CASE WHEN ${target.timestampCol} >= NOW() - INTERVAL '7 days' AND ${col} IS NULL THEN 1 ELSE NULL END) AS recent_nulls,
              COUNT(CASE WHEN ${target.timestampCol} >= NOW() - INTERVAL '37 days' AND ${target.timestampCol} < NOW() - INTERVAL '7 days' THEN 1 ELSE NULL END) AS base_cnt,
              COUNT(CASE WHEN ${target.timestampCol} >= NOW() - INTERVAL '37 days' AND ${target.timestampCol} < NOW() - INTERVAL '7 days' AND ${col} IS NULL THEN 1 ELSE NULL END) AS base_nulls
            FROM ${target.sqlTable}
          `;
          assertSafeReadOnlySql(q);
          const res = await tx.unsafe<Row[]>(q);
          const row = res[0];
          const recentCount = Number(row?.["recent_cnt"] ?? 0);
          const recentNulls = Number(row?.["recent_nulls"] ?? 0);
          const baselineCount = Number(row?.["base_cnt"] ?? 0);
          const baselineNulls = Number(row?.["base_nulls"] ?? 0);

          const recentNullPct =
            recentCount > 0 ? (recentNulls / recentCount) * 100 : 0;
          const baselineNullPct =
            baselineCount > 0 ? (baselineNulls / baselineCount) * 100 : 0;
          const spikePctPoints = recentNullPct - baselineNullPct;

          stats.push({
            modelName: target.modelName,
            column: col,
            recentCount,
            recentNullPct: Math.round(recentNullPct * 100) / 100,
            baselineCount,
            baselineNullPct: Math.round(baselineNullPct * 100) / 100,
            spikePctPoints: Math.round(spikePctPoints * 100) / 100,
          });
        }
      }

      return stats;
    });
  }

  public async getDuplicateKeyStats(
    targets: DuplicateKeyTarget[],
    dateBounds: DateBounds,
    flags: SabotageFlags
  ): Promise<DuplicateKeyStat[]> {
    if (targets.length === 0) {
      return [];
    }

    return this.withReadOnlySabotageTx(flags, async (tx) => {
      const stats: DuplicateKeyStat[] = [];

      for (const target of targets) {
        assertSafeIdentifier(target.sqlTable);
        assertSafeIdentifier(target.idempotencyKey);

        const params: string[] = [];
        const conds: string[] = [];
        if (target.eventTimeCol) {
          assertSafeIdentifier(target.eventTimeCol);
          if (dateBounds.start && target.modelName !== "subscriptions") {
            params.push(dateBounds.start.toISOString());
            conds.push(`${target.eventTimeCol} >= $${params.length}`);
          }
          if (dateBounds.end) {
            params.push(dateBounds.end.toISOString());
            conds.push(`${target.eventTimeCol} < $${params.length}`);
          }
        }

        const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
        const q = `SELECT COUNT(*) AS total_rows, COUNT(DISTINCT ${target.idempotencyKey}) AS unique_keys FROM ${target.sqlTable} ${whereSql}`;
        assertSafeReadOnlySql(q);
        const res = await tx.unsafe<Row[]>(q, params);
        const row = res[0];
        const totalRows = Number(row?.["total_rows"] ?? 0);
        const uniqueKeys = Number(row?.["unique_keys"] ?? 0);

        stats.push({
          modelName: target.modelName,
          idempotencyKey: target.idempotencyKey,
          totalRows,
          uniqueKeys,
          duplicateCount: Math.max(0, totalRows - uniqueKeys),
        });
      }

      return stats;
    });
  }

  public async getPrePostJoinCounts(
    targets: PrePostJoinTarget[],
    dateBounds: DateBounds,
    flags: SabotageFlags
  ): Promise<PrePostJoinStat[]> {
    if (targets.length === 0) {
      return [];
    }

    return this.withReadOnlySabotageTx(flags, async (tx) => {
      const stats: PrePostJoinStat[] = [];

      for (const target of targets) {
        assertSafeIdentifier(target.sqlTable);
        const baseAlias = `base_${target.modelName}`;
        assertSafeIdentifier(baseAlias);

        const params: string[] = [];
        const conds: string[] = [];
        if (target.eventTimeCol) {
          assertSafeIdentifier(target.eventTimeCol);
          if (dateBounds.start && target.modelName !== "subscriptions") {
            params.push(dateBounds.start.toISOString());
            conds.push(`${baseAlias}.${target.eventTimeCol} >= $${params.length}`);
          }
          if (dateBounds.end) {
            params.push(dateBounds.end.toISOString());
            conds.push(`${baseAlias}.${target.eventTimeCol} < $${params.length}`);
          }
        }
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";

        const preSql = `SELECT COUNT(*) AS cnt FROM ${target.sqlTable} AS ${baseAlias} ${whereSql}`;
        assertSafeReadOnlySql(preSql);
        const preRes = await tx.unsafe<Row[]>(preSql, params);
        const preJoinCount = Number(preRes[0]?.["cnt"] ?? 0);

        if (target.joinEdges.length === 0) {
          stats.push({
            modelName: target.modelName,
            preJoinCount,
            postJoinCount: preJoinCount,
            fanOutDetected: false,
          });
          continue;
        }

        const joinClauses = target.joinEdges.map((edge) => {
          assertSafeIdentifier(edge.toTable);
          assertSafeIdentifier(edge.fromAlias);
          assertSafeIdentifier(edge.toAlias);
          assertSafeIdentifier(edge.fromCol);
          assertSafeIdentifier(edge.toCol);
          return `LEFT JOIN ${edge.toTable} AS ${edge.toAlias} ON ${edge.fromAlias}.${edge.fromCol} = ${edge.toAlias}.${edge.toCol}`;
        });

        const postSql = `SELECT COUNT(*) AS cnt FROM ${target.sqlTable} AS ${baseAlias} ${joinClauses.join(" ")} ${whereSql}`;
        assertSafeReadOnlySql(postSql);
        const postRes = await tx.unsafe<Row[]>(postSql, params);
        const postJoinCount = Number(postRes[0]?.["cnt"] ?? 0);

        stats.push({
          modelName: target.modelName,
          preJoinCount,
          postJoinCount,
          fanOutDetected: postJoinCount > preJoinCount,
        });
      }

      return stats;
    });
  }
}
