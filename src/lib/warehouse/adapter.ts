import type { SabotageFlags } from "@/lib/semantic/types";
import type { QueryRow } from "@/lib/verifier/types";

export interface QueryExecutionResult {
  rows: QueryRow[];
  rowCount: number;
  durationMs: number;
}

export interface FreshnessTarget {
  modelName: string;
  sqlTable: string;
  timestampCol: string;
  slaHours: number;
}

export interface FreshnessStat {
  modelName: string;
  sqlTable: string;
  maxUpdatedAt: string | null;
  lagHours: number | null;
  slaHours: number;
}

export interface NullRateTarget {
  modelName: string;
  sqlTable: string;
  timestampCol: string;
  columns: string[];
}

export interface NullRateStat {
  modelName: string;
  column: string;
  recentCount: number;
  recentNullPct: number;
  baselineCount: number;
  baselineNullPct: number;
  spikePctPoints: number;
}

export interface DuplicateKeyTarget {
  modelName: string;
  sqlTable: string;
  idempotencyKey: string;
  eventTimeCol?: string;
}

export interface DuplicateKeyStat {
  modelName: string;
  idempotencyKey: string;
  totalRows: number;
  uniqueKeys: number;
  duplicateCount: number;
}

export interface JoinCountEdge {
  fromAlias: string;
  toAlias: string;
  toTable: string;
  fromCol: string;
  toCol: string;
}

export interface PrePostJoinTarget {
  modelName: string;
  sqlTable: string;
  eventTimeCol?: string;
  joinEdges: JoinCountEdge[];
}

export interface PrePostJoinStat {
  modelName: string;
  preJoinCount: number;
  postJoinCount: number;
  fanOutDetected: boolean;
}

export interface DateBounds {
  start: Date | null;
  end: Date | null;
}

export interface WarehouseAdapter {
  readonly dialect: "postgresql" | "snowflake";
  executeReadOnly(
    sqlText: string,
    params: Array<string | number>,
    flags: SabotageFlags
  ): Promise<QueryExecutionResult>;
  getFreshnessStats(
    targets: FreshnessTarget[],
    flags: SabotageFlags
  ): Promise<FreshnessStat[]>;
  getNullRates(
    targets: NullRateTarget[],
    flags: SabotageFlags
  ): Promise<NullRateStat[]>;
  getDuplicateKeyStats(
    targets: DuplicateKeyTarget[],
    dateBounds: DateBounds,
    flags: SabotageFlags
  ): Promise<DuplicateKeyStat[]>;
  getPrePostJoinCounts(
    targets: PrePostJoinTarget[],
    dateBounds: DateBounds,
    flags: SabotageFlags
  ): Promise<PrePostJoinStat[]>;
}
