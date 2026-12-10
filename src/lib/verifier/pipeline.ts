import { runAdversarialVerifier } from "@/lib/llm/adversarial-verifier";
import type { CompiledSemanticQuery } from "@/lib/semantic/compiler";
import type {
  SabotageFlags,
  SemanticQueryPlan,
  SemanticSchema,
} from "@/lib/semantic/types";
import type { WarehouseAdapter } from "@/lib/warehouse/adapter";
import {
  runCheck1FanoutAndDuplicates,
  runCheck2FreshnessAndNulls,
  runCheck3Reconciliation,
  runCheck4PartialPeriod,
} from "./checks";
import type {
  NaiveComparisonSummary,
  PipelineOutcome,
  QueryRow,
  Verdict,
  VerificationCheckResult,
} from "./types";

export function computeFinalVerdict(
  checks1to4: VerificationCheckResult[],
  llmVerdict: Verdict
): Verdict {
  const hasCritical = checks1to4.some((c) => c.severity === "CRITICAL");
  if (hasCritical || llmVerdict === "BLOCKED") {
    return "BLOCKED";
  }
  const hasWarn = checks1to4.some((c) => c.severity === "WARN");
  if (hasWarn || llmVerdict === "WARN") {
    return "WARN";
  }
  return "VERIFIED";
}

function sumColumn(rows: QueryRow[], colName: string): number {
  return rows.reduce((sum, row) => {
    const val = row[colName];
    const num = typeof val === "number" ? val : Number(val);
    return Number.isFinite(num) ? sum + num : sum;
  }, 0);
}

function findMatchingNaiveNumericColumn(
  naiveRows: QueryRow[],
  targetMeasure: string
): string | null {
  const firstRow = naiveRows[0];
  if (!firstRow) {
    return null;
  }
  const numericCols = Object.keys(firstRow).filter((k) => {
    const val = firstRow[k];
    return typeof val === "number" && Number.isFinite(val);
  });
  if (numericCols.length === 0) {
    return null;
  }

  if (numericCols.includes(targetMeasure)) {
    return targetMeasure;
  }

  const lowerTarget = targetMeasure.toLowerCase();
  const patterns: RegExp[] = [];
  if (lowerTarget.includes("net")) {
    patterns.push(/net.*mrr|net.*rev|net_mrr|net_revenue/i);
  }
  if (lowerTarget.includes("gross")) {
    patterns.push(/gross.*billed|gross.*rev|total.*rev|billed|revenue/i);
  }
  if (lowerTarget.includes("contracted")) {
    patterns.push(/contracted.*mrr|active.*mrr|mrr/i);
  }
  if (lowerTarget.includes("refund")) {
    patterns.push(/refund/i);
  }

  for (const pat of patterns) {
    const match = numericCols.find((c) => pat.test(c));
    if (match) {
      return match;
    }
  }

  return numericCols[0] ?? null;
}

export function computeNaiveComparison(
  verifiedRows: QueryRow[],
  naiveRows: QueryRow[] | null,
  preferredMeasures: string[]
): NaiveComparisonSummary | null {
  if (!naiveRows || naiveRows.length === 0 || verifiedRows.length === 0) {
    return null;
  }

  const sampleVerified = verifiedRows[0]!;
  const verifiedNumericCols = Object.keys(sampleVerified).filter(
    (k) => typeof sampleVerified[k] === "number"
  );

  const primaryMeasure =
    preferredMeasures.find((m) => verifiedNumericCols.includes(m)) ??
    verifiedNumericCols[0] ??
    null;

  if (!primaryMeasure) {
    return null;
  }

  const verifiedTotal = Math.round(sumColumn(verifiedRows, primaryMeasure) * 100) / 100;
  const naiveCol = findMatchingNaiveNumericColumn(naiveRows, primaryMeasure);
  if (!naiveCol) {
    return {
      naiveTotal: null,
      verifiedTotal,
      deltaUsd: null,
      deltaPct: null,
      primaryMeasure,
      divergenceDetected: false,
    };
  }

  const naiveTotal = Math.round(sumColumn(naiveRows, naiveCol) * 100) / 100;
  const deltaUsd = Math.round((naiveTotal - verifiedTotal) * 100) / 100;
  const deltaPct =
    verifiedTotal !== 0
      ? Math.round((deltaUsd / Math.abs(verifiedTotal)) * 1000) / 10
      : null;

  const divergenceDetected =
    deltaPct !== null
      ? Math.abs(deltaPct) > 1
      : Math.abs(deltaUsd) > 1;

  return {
    naiveTotal,
    verifiedTotal,
    deltaUsd,
    deltaPct,
    primaryMeasure,
    divergenceDetected,
  };
}

export interface PipelineProgressCallbacks {
  onCheckStart?: (id: VerificationCheckResult["id"], name: string) => void | Promise<void>;
  onCheckResult?: (check: VerificationCheckResult) => void | Promise<void>;
}

export interface RunVerificationPipelineInput {
  adapter: WarehouseAdapter;
  question: string;
  schema: SemanticSchema;
  plan: SemanticQueryPlan;
  compiled: CompiledSemanticQuery;
  primaryRows: QueryRow[];
  naiveRows?: QueryRow[] | null;
  flags: SabotageFlags;
  now?: Date;
  callbacks?: PipelineProgressCallbacks;
}

export async function runVerificationPipeline(
  input: RunVerificationPipelineInput
): Promise<PipelineOutcome> {
  const pipelineStart = performance.now();
  const now = input.now ?? new Date();
  const checks: VerificationCheckResult[] = [];

  // Check 1: Fan-Out & Duplicate Idempotency Key Guard
  await input.callbacks?.onCheckStart?.(
    "fanout_grain_guard",
    "Fan-Out & Idempotency Guard"
  );
  const check1Out = await runCheck1FanoutAndDuplicates(
    input.adapter,
    input.plan,
    input.schema,
    input.compiled,
    input.flags,
    now
  );
  checks.push(check1Out.check);
  await input.callbacks?.onCheckResult?.(check1Out.check);

  // Check 2: Freshness SLA & Null-Spike Guard
  await input.callbacks?.onCheckStart?.(
    "freshness_null_guard",
    "Freshness SLA & Null-Spike Guard"
  );
  const check2 = await runCheck2FreshnessAndNulls(
    input.adapter,
    input.schema,
    input.compiled,
    input.flags
  );
  checks.push(check2);
  await input.callbacks?.onCheckResult?.(check2);

  // Check 3: Canonical Reconciliation Control Query
  await input.callbacks?.onCheckStart?.(
    "reconciliation_guard",
    "Canonical Reconciliation Control"
  );
  const check3Out = await runCheck3Reconciliation(
    input.adapter,
    input.plan,
    input.schema,
    input.compiled,
    input.primaryRows,
    input.flags,
    now
  );
  checks.push(check3Out.check);
  await input.callbacks?.onCheckResult?.(check3Out.check);

  // Check 4: Partial-Period Trap Detector
  await input.callbacks?.onCheckStart?.(
    "partial_period_guard",
    "Partial-Period Trap Detector"
  );
  const check4 = await runCheck4PartialPeriod(
    input.adapter,
    input.plan,
    input.schema,
    input.compiled,
    input.flags,
    now
  );
  checks.push(check4);
  await input.callbacks?.onCheckResult?.(check4);

  // Check 5: Separate Adversarial LLM Pass + Non-Overridable Policy Gate
  await input.callbacks?.onCheckStart?.(
    "adversarial_llm_verdict",
    "Adversarial LLM Auditor & Policy Gate"
  );
  const llmStart = performance.now();
  const llmAudit = await runAdversarialVerifier({
    question: input.question,
    schema: input.schema,
    plan: input.plan,
    compiledSql: input.compiled.sql,
    sampleRows: check1Out.reconciledData ?? input.primaryRows,
    checks1to4: checks,
  });
  const finalVerdict = computeFinalVerdict(checks, llmAudit.llmVerdict);
  const llmDurationMs = Math.round(performance.now() - llmStart);

  const check5: VerificationCheckResult = {
    id: "adversarial_llm_verdict",
    name: "Adversarial LLM Auditor & Policy Gate",
    status:
      finalVerdict === "BLOCKED"
        ? "FAIL"
        : finalVerdict === "WARN"
          ? "WARN"
          : "PASS",
    severity:
      finalVerdict === "BLOCKED"
        ? "CRITICAL"
        : finalVerdict === "WARN"
          ? "WARN"
          : "INFO",
    summary: llmAudit.executiveCaveat,
    details: {
      llmVerdict: llmAudit.llmVerdict,
      enforcedVerdict: finalVerdict,
      policyGateOverrodeLlm: finalVerdict !== llmAudit.llmVerdict,
      recommendedAction: llmAudit.recommendedAction,
      semanticAlignmentNotes: llmAudit.semanticAlignmentNotes,
    },
    durationMs: llmDurationMs,
  };
  checks.push(check5);
  await input.callbacks?.onCheckResult?.(check5);

  const comparisonTargetRows = check1Out.reconciledData ?? input.primaryRows;
  const naiveComparison = computeNaiveComparison(
    comparisonTargetRows,
    input.naiveRows ?? null,
    input.plan.measures
  );

  const executionMs = Math.round(performance.now() - pipelineStart);

  return {
    verdict: finalVerdict,
    caveat: llmAudit.executiveCaveat,
    recommendedAction: llmAudit.recommendedAction,
    semanticAlignmentNotes: llmAudit.semanticAlignmentNotes,
    checks,
    compiledSql: input.compiled.sql,
    data: input.primaryRows,
    reconciledData: check1Out.reconciledData,
    reconciledSql: check1Out.reconciledSql,
    naiveComparison,
    executionMs,
  };
}
