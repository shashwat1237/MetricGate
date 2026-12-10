import {
  compileSemanticPlan,
  type CompiledSemanticQuery,
} from "@/lib/semantic/compiler";
import type {
  SabotageFlags,
  SemanticQueryPlan,
  SemanticSchema,
} from "@/lib/semantic/types";
import type {
  DuplicateKeyTarget,
  FreshnessTarget,
  NullRateTarget,
  PrePostJoinTarget,
  WarehouseAdapter,
} from "@/lib/warehouse/adapter";
import type { QueryRow, VerificationCheckResult } from "./types";

export interface Check1Output {
  check: VerificationCheckResult;
  reconciledData: QueryRow[] | null;
  reconciledSql: string | null;
  duplicateCountTotal: number;
}

export async function runCheck1FanoutAndDuplicates(
  adapter: WarehouseAdapter,
  plan: SemanticQueryPlan,
  schema: SemanticSchema,
  compiled: CompiledSemanticQuery,
  flags: SabotageFlags,
  now: Date = new Date()
): Promise<Check1Output> {
  const started = performance.now();

  // 1A: Join fan-out pre/post row count check
  const joinTargets: PrePostJoinTarget[] = compiled.joinPlans.map((jp) => {
    const factModel = schema.models[jp.factModel]!;
    const baseAlias = `base_${jp.factModel}`;
    return {
      modelName: jp.factModel,
      sqlTable: factModel.sqlTable,
      eventTimeCol: factModel.eventTimeCol,
      joinEdges: jp.edges.map((edge) => ({
        fromAlias: edge.fromModel === jp.factModel ? baseAlias : `j_${edge.fromModel}`,
        toAlias: `j_${edge.toModel}`,
        toTable: schema.models[edge.toModel]!.sqlTable,
        fromCol: edge.fromCol,
        toCol: edge.toCol,
      })),
    };
  });

  const joinStats = await adapter.getPrePostJoinCounts(
    joinTargets,
    compiled.dateRangeBounds,
    flags
  );
  const fanoutFailures = joinStats.filter((s) => s.fanOutDetected);

  // 1B: Duplicate idempotency key check
  const dupTargets: DuplicateKeyTarget[] = [];
  for (const modelName of compiled.touchedModels) {
    const model = schema.models[modelName];
    if (model?.idempotencyKey) {
      dupTargets.push({
        modelName,
        sqlTable: model.sqlTable,
        idempotencyKey: model.idempotencyKey,
        eventTimeCol: model.eventTimeCol,
      });
    }
  }

  const dupStats = await adapter.getDuplicateKeyStats(
    dupTargets,
    compiled.dateRangeBounds,
    flags
  );
  const dupFailures = dupStats.filter((d) => d.duplicateCount > 0);
  const duplicateCountTotal = dupFailures.reduce((acc, d) => acc + d.duplicateCount, 0);

  let reconciledData: QueryRow[] | null = null;
  let reconciledSql: string | null = null;

  if (dupFailures.length > 0) {
    const dedupCompiled = compileSemanticPlan(plan, schema, {
      deduplicateKeys: true,
      now,
    });
    const dedupResult = await adapter.executeReadOnly(
      dedupCompiled.sql,
      dedupCompiled.params,
      flags
    );
    reconciledData = dedupResult.rows;
    reconciledSql = dedupCompiled.sql;
  }

  const durationMs = Math.round(performance.now() - started);

  if (fanoutFailures.length > 0 || dupFailures.length > 0) {
    const reasons: string[] = [];
    if (fanoutFailures.length > 0) {
      reasons.push(
        fanoutFailures
          .map(
            (f) =>
              `${f.modelName} join expanded rows from ${f.preJoinCount} to ${f.postJoinCount}`
          )
          .join("; ")
      );
    }
    if (dupFailures.length > 0) {
      reasons.push(
        dupFailures
          .map(
            (d) =>
              `${d.modelName} has ${d.duplicateCount} duplicate ${d.idempotencyKey} rows (${d.totalRows} total vs ${d.uniqueKeys} unique)`
          )
          .join("; ")
      );
    }

    return {
      check: {
        id: "fanout_grain_guard",
        name: "Fan-Out & Idempotency Guard",
        status: "FAIL",
        severity: "CRITICAL",
        summary: reasons.join(" | "),
        details: {
          joinStats,
          duplicateStats: dupStats,
          reconciledRowCount: reconciledData?.length ?? null,
        },
        durationMs,
      },
      reconciledData,
      reconciledSql,
      duplicateCountTotal,
    };
  }

  return {
    check: {
      id: "fanout_grain_guard",
      name: "Fan-Out & Idempotency Guard",
      status: "PASS",
      severity: "INFO",
      summary: `Zero join fan-out across ${joinStats.length} fact CTE(s) and zero duplicate idempotency keys.`,
      details: {
        joinStats,
        duplicateStats: dupStats,
      },
      durationMs,
    },
    reconciledData: null,
    reconciledSql: null,
    duplicateCountTotal: 0,
  };
}

export async function runCheck2FreshnessAndNulls(
  adapter: WarehouseAdapter,
  schema: SemanticSchema,
  compiled: CompiledSemanticQuery,
  flags: SabotageFlags
): Promise<VerificationCheckResult> {
  const started = performance.now();

  const freshnessTargets: FreshnessTarget[] = compiled.touchedModels.map((mName) => {
    const model = schema.models[mName]!;
    return {
      modelName: mName,
      sqlTable: model.sqlTable,
      timestampCol: model.timestampCol,
      slaHours: model.freshnessSlaHours,
    };
  });

  const freshnessStats = await adapter.getFreshnessStats(freshnessTargets, flags);

  const nullTargetsMap = new Map<string, Set<string>>();
  for (const bm of compiled.resolvedMeasures.base) {
    const cols = nullTargetsMap.get(bm.modelName) ?? new Set<string>();
    cols.add(bm.def.sqlCol);
    nullTargetsMap.set(bm.modelName, cols);
  }
  for (const dim of compiled.resolvedDimensions) {
    const cols = nullTargetsMap.get(dim.modelName) ?? new Set<string>();
    cols.add(dim.sqlCol);
    nullTargetsMap.set(dim.modelName, cols);
  }

  const nullTargets: NullRateTarget[] = Array.from(nullTargetsMap.entries()).map(
    ([modelName, cols]) => {
      const model = schema.models[modelName]!;
      return {
        modelName,
        sqlTable: model.sqlTable,
        timestampCol: model.timestampCol,
        columns: Array.from(cols),
      };
    }
  );

  const nullStats = await adapter.getNullRates(nullTargets, flags);

  const staleWarnings: string[] = [];
  let maxSeverity: "INFO" | "WARN" | "CRITICAL" = "INFO";

  for (const stat of freshnessStats) {
    if (stat.lagHours === null) {
      staleWarnings.push(`${stat.sqlTable} returned no rows (ingestion watermark unavailable)`);
      maxSeverity = "CRITICAL";
    } else if (stat.lagHours > 72) {
      staleWarnings.push(
        `${stat.sqlTable} is ${stat.lagHours.toFixed(1)}h stale (SLA: ${stat.slaHours}h, >72h critical)`
      );
      maxSeverity = "CRITICAL";
    } else if (stat.lagHours > stat.slaHours) {
      staleWarnings.push(
        `${stat.sqlTable} is ${stat.lagHours.toFixed(1)}h stale (SLA: ${stat.slaHours}h)`
      );
      if (maxSeverity === "INFO") {
        maxSeverity = "WARN";
      }
    }
  }

  const nullSpikes = nullStats.filter((n) => n.spikePctPoints > 5);
  for (const spike of nullSpikes) {
    staleWarnings.push(
      `${spike.modelName}.${spike.column} null rate spiked +${spike.spikePctPoints.toFixed(1)}pp (${spike.recentNullPct.toFixed(1)}% vs ${spike.baselineNullPct.toFixed(1)}% baseline)`
    );
    if (maxSeverity === "INFO") {
      maxSeverity = "WARN";
    }
  }

  const durationMs = Math.round(performance.now() - started);

  if (staleWarnings.length > 0) {
    return {
      id: "freshness_null_guard",
      name: "Freshness SLA & Null-Spike Guard",
      status: maxSeverity === "CRITICAL" ? "FAIL" : "WARN",
      severity: maxSeverity,
      summary: staleWarnings.join(" | "),
      details: {
        freshnessStats,
        nullStats,
      },
      durationMs,
    };
  }

  const maxLag = Math.max(
    0,
    ...freshnessStats.map((s) => (s.lagHours !== null ? s.lagHours : 0))
  );

  return {
    id: "freshness_null_guard",
    name: "Freshness SLA & Null-Spike Guard",
    status: "PASS",
    severity: "INFO",
    summary: `All ${freshnessStats.length} source view(s) within 24h SLA (max lag ${maxLag.toFixed(1)}h); no null-rate spikes.`,
    details: {
      freshnessStats,
      nullStats,
    },
    durationMs,
  };
}

export interface ReconciliationResultInput {
  measureName: string;
  groupedSum: number;
  ungroupedTotal: number;
}

export function evaluateReconciliationDrift(
  items: ReconciliationResultInput[],
  maxRelativeDrift = 0.0001
): {
  passed: boolean;
  maxDriftPct: number;
  details: Array<ReconciliationResultInput & { relativeDrift: number }>;
} {
  let maxDrift = 0;
  const details = items.map((item) => {
    const denom = Math.max(Math.abs(item.ungroupedTotal), 1e-9);
    const relativeDrift =
      item.groupedSum === item.ungroupedTotal
        ? 0
        : Math.abs(item.groupedSum - item.ungroupedTotal) / denom;
    if (relativeDrift > maxDrift) {
      maxDrift = relativeDrift;
    }
    return {
      ...item,
      relativeDrift,
    };
  });

  return {
    passed: maxDrift <= maxRelativeDrift,
    maxDriftPct: Math.round(maxDrift * 10000) / 100,
    details,
  };
}

export async function runCheck3Reconciliation(
  adapter: WarehouseAdapter,
  plan: SemanticQueryPlan,
  schema: SemanticSchema,
  compiled: CompiledSemanticQuery,
  primaryRows: QueryRow[],
  flags: SabotageFlags,
  now: Date = new Date()
): Promise<{
  check: VerificationCheckResult;
  controlTotals: Record<string, number>;
}> {
  const started = performance.now();

  const controlCompiled = compileSemanticPlan(plan, schema, {
    ungroupedControl: true,
    now,
  });
  const controlResult = await adapter.executeReadOnly(
    controlCompiled.sql,
    controlCompiled.params,
    flags
  );
  const controlRow = controlResult.rows[0] ?? {};

  const additiveColumns: string[] = [];
  for (const bm of compiled.resolvedMeasures.base) {
    if (bm.requestedDirectly && (bm.def.agg === "sum" || bm.def.agg === "count")) {
      additiveColumns.push(bm.alias);
    }
  }
  for (const dm of compiled.resolvedMeasures.derived) {
    if (dm.unit !== "percent") {
      additiveColumns.push(dm.alias);
    }
  }

  const inputs: ReconciliationResultInput[] = [];
  const controlTotals: Record<string, number> = {};

  for (const col of additiveColumns) {
    const ungroupedTotal = Number(controlRow[col] ?? 0);
    controlTotals[col] = ungroupedTotal;
    const groupedSum = primaryRows.reduce((acc, row) => {
      const v = row[col];
      return acc + (typeof v === "number" ? v : Number(v ?? 0));
    }, 0);
    inputs.push({
      measureName: col,
      groupedSum: Math.round(groupedSum * 10000) / 10000,
      ungroupedTotal: Math.round(ungroupedTotal * 10000) / 10000,
    });
  }

  const evalResult = evaluateReconciliationDrift(inputs);
  const durationMs = Math.round(performance.now() - started);

  if (!evalResult.passed) {
    return {
      check: {
        id: "reconciliation_guard",
        name: "Canonical Reconciliation Control",
        status: "FAIL",
        severity: "CRITICAL",
        summary: `Dimensional sum diverged from ungrouped canonical total by ${evalResult.maxDriftPct.toFixed(2)}% (threshold 0.01%).`,
        details: {
          comparisons: evalResult.details,
          controlSql: controlCompiled.sql,
        },
        durationMs,
      },
      controlTotals,
    };
  }

  return {
    check: {
      id: "reconciliation_guard",
      name: "Canonical Reconciliation Control",
      status: "PASS",
      severity: "INFO",
      summary: `Dimensional totals reconcile within 0.00% of canonical ungrouped control query across ${inputs.length} additive measure(s).`,
      details: {
        comparisons: evalResult.details,
        controlTotals,
      },
      durationMs,
    },
    controlTotals,
  };
}

export interface PartialPeriodEvalInput {
  elapsedDays: number;
  totalDaysInPeriod: number;
  periodLabel: string;
}

export interface PartialPeriodEvalOutput {
  isPartial: boolean;
  coverageRatio: number;
  coveragePct: number;
  message: string;
}

export function evaluatePartialPeriod(
  input: PartialPeriodEvalInput
): PartialPeriodEvalOutput {
  const safeTotal = Math.max(1, input.totalDaysInPeriod);
  const safeElapsed = Math.max(0, Math.min(input.elapsedDays, safeTotal));
  const coverageRatio = safeElapsed / safeTotal;
  const coveragePct = Math.round(coverageRatio * 1000) / 10;
  const isPartial = coverageRatio < 0.9;

  return {
    isPartial,
    coverageRatio,
    coveragePct,
    message: isPartial
      ? `Latest ${input.periodLabel} covers only ${safeElapsed} of ${safeTotal} days (${coveragePct}% elapsed). Period-over-period comparisons may show an artificial drop.`
      : `Latest ${input.periodLabel} covers ${safeElapsed} of ${safeTotal} days (${coveragePct}% complete).`,
  };
}

function daysInUtcMonth(year: number, monthZeroIndexed: number): number {
  return new Date(Date.UTC(year, monthZeroIndexed + 1, 0)).getUTCDate();
}

export async function runCheck4PartialPeriod(
  adapter: WarehouseAdapter,
  plan: SemanticQueryPlan,
  schema: SemanticSchema,
  compiled: CompiledSemanticQuery,
  flags: SabotageFlags,
  now: Date = new Date()
): Promise<VerificationCheckResult> {
  const started = performance.now();

  const checksCurrentPeriod =
    plan.comparePriorPeriod ||
    plan.dateRange.preset === "mom_comparison" ||
    plan.dateRange.preset === "this_month" ||
    plan.timeGrain === "month" ||
    plan.timeGrain === "week";

  if (!checksCurrentPeriod) {
    return {
      id: "partial_period_guard",
      name: "Partial-Period Trap Detector",
      status: "PASS",
      severity: "INFO",
      summary: "Query does not rely on an incomplete current period comparison.",
      details: {
        preset: plan.dateRange.preset,
        timeGrain: plan.timeGrain,
      },
      durationMs: Math.round(performance.now() - started),
    };
  }

  // Pick primary transactional fact model with an eventTimeCol
  const primaryModelName =
    compiled.resolvedMeasures.base.find(
      (b) => b.modelName === "invoices" || b.modelName === "refunds"
    )?.modelName ?? compiled.resolvedMeasures.base[0]?.modelName;

  const model = primaryModelName ? schema.models[primaryModelName] : undefined;
  if (!model || !model.eventTimeCol) {
    return {
      id: "partial_period_guard",
      name: "Partial-Period Trap Detector",
      status: "PASS",
      severity: "INFO",
      summary: "No event-time series column involved in current period comparison.",
      details: {},
      durationMs: Math.round(performance.now() - started),
    };
  }

  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth();
  const startOfCurrentMonth = new Date(Date.UTC(currentYear, currentMonth, 1));
  const startOfNextMonth = new Date(Date.UTC(currentYear, currentMonth + 1, 1));
  const totalDays = daysInUtcMonth(currentYear, currentMonth);

  const boundsEnd = compiled.dateRangeBounds.end;
  const spansCurrentMonth =
    !boundsEnd || boundsEnd.getTime() > startOfCurrentMonth.getTime();

  if (!spansCurrentMonth) {
    return {
      id: "partial_period_guard",
      name: "Partial-Period Trap Detector",
      status: "PASS",
      severity: "INFO",
      summary: "Date range concludes before the current incomplete calendar month.",
      details: {
        boundsEnd: boundsEnd?.toISOString() ?? null,
      },
      durationMs: Math.round(performance.now() - started),
    };
  }

  const q = `SELECT MIN(${model.eventTimeCol}) AS min_ts, MAX(${model.eventTimeCol}) AS max_ts, COUNT(*) AS cnt FROM ${model.sqlTable} WHERE ${model.eventTimeCol} >= $1 AND ${model.eventTimeCol} < $2`;
  const res = await adapter.executeReadOnly(
    q,
    [startOfCurrentMonth.toISOString(), startOfNextMonth.toISOString()],
    flags
  );

  const row = res.rows[0];
  const maxTsRaw = row?.["max_ts"];
  const rowCnt = Number(row?.["cnt"] ?? 0);

  let elapsedDays = now.getUTCDate();
  if (typeof maxTsRaw === "string" && rowCnt > 0) {
    const maxDate = new Date(maxTsRaw);
    if (!Number.isNaN(maxDate.getTime())) {
      elapsedDays = maxDate.getUTCDate();
    }
  } else if (rowCnt === 0) {
    elapsedDays = 0;
  }

  const monthLabel = startOfCurrentMonth.toLocaleString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

  const evalPeriod = evaluatePartialPeriod({
    elapsedDays,
    totalDaysInPeriod: totalDays,
    periodLabel: `month (${monthLabel})`,
  });

  const durationMs = Math.round(performance.now() - started);

  if (evalPeriod.isPartial) {
    return {
      id: "partial_period_guard",
      name: "Partial-Period Trap Detector",
      status: "WARN",
      severity: "WARN",
      summary: evalPeriod.message,
      details: {
        elapsedDays,
        totalDaysInPeriod: totalDays,
        coveragePct: evalPeriod.coveragePct,
        maxEventTimestamp: typeof maxTsRaw === "string" ? maxTsRaw : null,
        monthRowCount: rowCnt,
      },
      durationMs,
    };
  }

  return {
    id: "partial_period_guard",
    name: "Partial-Period Trap Detector",
    status: "PASS",
    severity: "INFO",
    summary: evalPeriod.message,
    details: {
      elapsedDays,
      totalDaysInPeriod: totalDays,
      coveragePct: evalPeriod.coveragePct,
    },
    durationMs,
  };
}
