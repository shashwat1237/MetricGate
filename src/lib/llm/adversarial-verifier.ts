import type { SemanticQueryPlan, SemanticSchema } from "@/lib/semantic/types";
import {
  AdversarialAuditOutputSchema,
  type AdversarialAuditOutput,
  type QueryRow,
  type VerificationCheckResult,
} from "@/lib/verifier/types";
import { generateStructuredJson } from "./groq";

export interface AdversarialVerifierInput {
  question: string;
  schema: SemanticSchema;
  plan: SemanticQueryPlan;
  compiledSql: string;
  sampleRows: QueryRow[];
  checks1to4: VerificationCheckResult[];
}

export async function runAdversarialVerifier(
  input: AdversarialVerifierInput
): Promise<AdversarialAuditOutput> {
  const systemPrompt = `You are MetricGate's Adversarial Data Auditor (Check #5).
Your job is to inspect an analytics query, its semantic metric definitions, its compiled SQL, sample output rows, and deterministic pre-action verification checks (Checks 1-4) with extreme skepticism.
You must surface hidden risks (fan-out inflation, duplicate webhook ingestion, stale ETL lag, partial-period bias, or semantic mismatch) in plain English for an executive decision-maker.

Output strict JSON matching:
{
  "llmVerdict": "VERIFIED" | "WARN" | "BLOCKED",
  "executiveCaveat": string,
  "recommendedAction": string,
  "semanticAlignmentNotes": string
}

Guidelines:
- Never downplay any FAIL or WARN from Checks 1-4.
- Keep executiveCaveat concise (1-3 sentences), citing concrete metrics/lag/counts from the check results when present.
- Keep recommendedAction actionable and specific.
- Return ONLY valid JSON.`;

  const userPrompt = JSON.stringify({
    question: input.question,
    semanticQueryPlan: input.plan,
    derivedMeasuresInSchema: input.schema.derivedMeasures,
    compiledSql: input.compiledSql,
    sampleRows: input.sampleRows.slice(0, 10),
    deterministicChecks: input.checks1to4,
  });

  return generateStructuredJson({
    systemPrompt,
    userPrompt,
    schema: AdversarialAuditOutputSchema,
    temperature: 0,
  });
}
