import { compileSemanticPlan } from "@/lib/semantic/compiler";
import {
  SemanticQueryPlanSchema,
  type SemanticQueryPlan,
  type SemanticSchema,
} from "@/lib/semantic/types";
import { generateStructuredJson } from "./groq";

function summarizeSemanticSchema(schema: SemanticSchema): string {
  const modelsSummary = Object.values(schema.models).map((m) => ({
    name: m.name,
    dimensions: Object.entries(m.dimensions).map(([k, d]) => ({
      field: `${m.name}.${k}`,
      type: d.type,
      description: d.description,
    })),
    measures: Object.entries(m.measures).map(([k, ms]) => ({
      name: k,
      qualifiedName: `${m.name}.${k}`,
      unit: ms.unit,
      description: ms.description,
    })),
  }));

  const derivedSummary = Object.entries(schema.derivedMeasures).map(([k, d]) => ({
    name: k,
    dependsOn: d.dependsOn,
    unit: d.unit,
    description: d.description,
  }));

  return JSON.stringify({
    models: modelsSummary,
    derivedMeasures: derivedSummary,
    joinGraph: schema.joinGraph,
  });
}

export async function planSemanticQuery(
  question: string,
  schema: SemanticSchema,
  now: Date = new Date()
): Promise<SemanticQueryPlan> {
  const todayIso = now.toISOString().slice(0, 10);
  const schemaText = summarizeSemanticSchema(schema);

  const systemPrompt = `You are MetricGate's Semantic Query Planner.
Convert the user's natural-language analytics question into a strict SemanticQueryPlan JSON object.
NEVER write raw SQL. NEVER invent table names, measure names, or dimension names outside the Semantic Schema.

Active Semantic Schema:
${schemaText}

Output JSON schema:
{
  "measures": string[],           // 1 to 6 measure names (use derived measure names like "net_mrr_usd" or base measure names like "gross_billed_usd", "total_refunds_usd", "contracted_mrr_usd")
  "dimensions": string[],         // 0 to 4 qualified dimension fields like "subscriptions.plan_tier" or "customers.region"
  "timeGrain": "day" | "week" | "month" | "quarter" | null,
  "dateRange": {
    "preset": "last_month" | "this_month" | "mom_comparison" | "last_90_days" | "last_6_months" | "all_time",
    "start"?: "YYYY-MM-DD",
    "end"?: "YYYY-MM-DD"
  },
  "filters": [{ "field": "model.dimension", "op": "=" | "!=" | "in" | ">" | "<" | ">=" | "<=", "value": string | number | string[] }],
  "comparePriorPeriod": boolean,
  "orderBy"?: { "field": string, "direction": "asc" | "desc" },
  "limit": number
}

Rules:
1. Today's UTC date is ${todayIso}.
2. If the user asks for "this month compared to last month" or "month over month", set dateRange.preset = "mom_comparison", timeGrain = "month", and comparePriorPeriod = true.
3. If the user asks for "over the last 90 days", set dateRange.preset = "last_90_days" and timeGrain = null (unless they ask for a daily/weekly/monthly trend).
4. If the user asks for "last month", set dateRange.preset = "last_month".
5. If the user asks for "Net MRR" or "net revenue", use "net_mrr_usd". Include other requested measures explicitly (e.g. "gross_billed_usd", "total_refunds_usd").
6. Always use qualified dimension names (e.g. "subscriptions.plan_tier", "customers.region").
7. Return ONLY valid JSON.`;

  let plan = await generateStructuredJson({
    systemPrompt,
    userPrompt: `Question: ${question}`,
    schema: SemanticQueryPlanSchema,
    temperature: 0,
  });

  // Verify the plan compiles deterministically; if compilation fails, ask Groq once to fix it
  try {
    compileSemanticPlan(plan, schema, { now });
    return plan;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    plan = await generateStructuredJson({
      systemPrompt,
      userPrompt: `Question: ${question}\n\nYour previous SemanticQueryPlan (${JSON.stringify(
        plan
      )}) failed semantic compilation with error: ${errMsg}. Fix the plan using only valid measures, dimensions, and fan-out-safe join paths.`,
      schema: SemanticQueryPlanSchema,
      temperature: 0,
    });
    compileSemanticPlan(plan, schema, { now });
    return plan;
  }
}
