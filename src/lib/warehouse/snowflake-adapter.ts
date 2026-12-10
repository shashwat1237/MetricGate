import type { SabotageFlags } from "@/lib/semantic/types";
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

export interface SnowflakeConnectionConfig {
  account: string;
  username: string;
  warehouse: string;
  database: string;
  schema: string;
  role: string;
  statementTimeoutSeconds?: number;
}

export class SnowflakeNotConfiguredError extends Error {
  constructor(message = "Snowflake warehouse credentials are not configured in this environment.") {
    super(message);
    this.name = "SnowflakeNotConfiguredError";
  }
}

/**
 * Typed Snowflake WarehouseAdapter implementation showing dialect-specific
 * STATEMENT_TIMEOUT_IN_SECONDS and INFORMATION_SCHEMA.TABLES LAST_ALTERED
 * freshness query generation. Execution requires live Snowflake credentials.
 */
export class SnowflakeWarehouseAdapter implements WarehouseAdapter {
  public readonly dialect = "snowflake" as const;
  public readonly config: SnowflakeConnectionConfig;

  constructor(config: SnowflakeConnectionConfig) {
    this.config = {
      ...config,
      statementTimeoutSeconds: config.statementTimeoutSeconds ?? 5,
    };
  }

  public buildFreshnessMetadataSql(tableNames: string[]): string {
    const quoted = tableNames
      .map((name) => `'${name.replace(/'/g, "''").toUpperCase()}'`)
      .join(", ");
    return `
      SELECT
        TABLE_NAME,
        LAST_ALTERED,
        DATEDIFF('hour', LAST_ALTERED, CURRENT_TIMESTAMP()) AS LAG_HOURS
      FROM ${this.config.database}.INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = '${this.config.schema.toUpperCase()}'
        AND TABLE_NAME IN (${quoted})
    `.trim();
  }

  public getSessionParameterStatements(): string[] {
    const timeout = this.config.statementTimeoutSeconds ?? 5;
    return [
      `ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = ${timeout}`,
      `USE ROLE ${this.config.role}`,
      `USE WAREHOUSE ${this.config.warehouse}`,
    ];
  }

  public async executeReadOnly(
    _sqlText: string,
    _params: Array<string | number>,
    _flags: SabotageFlags
  ): Promise<QueryExecutionResult> {
    throw new SnowflakeNotConfiguredError(
      `Snowflake execution for account '${this.config.account}' is not enabled in the free-tier Supabase runtime.`
    );
  }

  public async getFreshnessStats(
    _targets: FreshnessTarget[],
    _flags: SabotageFlags
  ): Promise<FreshnessStat[]> {
    throw new SnowflakeNotConfiguredError();
  }

  public async getNullRates(
    _targets: NullRateTarget[],
    _flags: SabotageFlags
  ): Promise<NullRateStat[]> {
    throw new SnowflakeNotConfiguredError();
  }

  public async getDuplicateKeyStats(
    _targets: DuplicateKeyTarget[],
    _dateBounds: DateBounds,
    _flags: SabotageFlags
  ): Promise<DuplicateKeyStat[]> {
    throw new SnowflakeNotConfiguredError();
  }

  public async getPrePostJoinCounts(
    _targets: PrePostJoinTarget[],
    _dateBounds: DateBounds,
    _flags: SabotageFlags
  ): Promise<PrePostJoinStat[]> {
    throw new SnowflakeNotConfiguredError();
  }
}
