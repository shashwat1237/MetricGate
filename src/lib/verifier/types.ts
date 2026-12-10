import { z } from "zod";

export const VerdictSchema = z.enum(["VERIFIED", "WARN", "BLOCKED"]);
export type Verdict = z.infer<typeof VerdictSchema>;

export const CheckIdSchema = z.enum([
  "fanout_grain_guard",
  "freshness_null_guard",
  "reconciliation_guard",
  "partial_period_guard",
  "adversarial_llm_verdict",
]);
export type CheckId = z.infer<typeof CheckIdSchema>;

export const CheckStatusSchema = z.enum(["PASS", "WARN", "FAIL"]);
export type CheckStatus = z.infer<typeof CheckStatusSchema>;

export const CheckSeveritySchema = z.enum(["INFO", "WARN", "CRITICAL"]);
export type CheckSeverity = z.infer<typeof CheckSeveritySchema>;

export const VerificationCheckResultSchema = z.object({
  id: CheckIdSchema,
  name: z.string(),
  status: CheckStatusSchema,
  severity: CheckSeveritySchema,
  summary: z.string(),
  details: z.record(z.string(), z.unknown()),
  durationMs: z.number().nonnegative(),
});
export type VerificationCheckResult = z.infer<typeof VerificationCheckResultSchema>;

export const AdversarialAuditOutputSchema = z.object({
  llmVerdict: VerdictSchema,
  executiveCaveat: z.string().min(1),
  recommendedAction: z.string().min(1),
  semanticAlignmentNotes: z.string().min(1),
});
export type AdversarialAuditOutput = z.infer<typeof AdversarialAuditOutputSchema>;

export type QueryRow = Record<string, string | number | boolean | null>;

export interface NaiveComparisonSummary {
  naiveTotal: number | null;
  verifiedTotal: number | null;
  deltaUsd: number | null;
  deltaPct: number | null;
  primaryMeasure: string | null;
  divergenceDetected: boolean;
}

export interface PipelineOutcome {
  verdict: Verdict;
  caveat: string;
  recommendedAction: string;
  semanticAlignmentNotes: string;
  checks: VerificationCheckResult[];
  compiledSql: string;
  data: QueryRow[];
  reconciledData: QueryRow[] | null;
  reconciledSql: string | null;
  naiveComparison: NaiveComparisonSummary | null;
  executionMs: number;
}
