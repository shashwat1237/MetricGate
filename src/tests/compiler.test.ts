import { describe, expect, it } from "vitest";
import { compileSemanticPlan } from "@/lib/semantic/compiler";
import { DEFAULT_SEMANTIC_SCHEMA } from "@/lib/semantic/default-schema";
import {
  FanOutUnsafeJoinError,
  SemanticCompilationError,
  SemanticQueryPlanSchema,
} from "@/lib/semantic/types";

describe("Semantic SQL Compiler", () => {
  it("compiles net_mrr_usd by subscriptions.plan_tier with isolated CTEs joined via cte_spine", () => {
    const plan = SemanticQueryPlanSchema.parse({
      measures: ["net_mrr_usd", "gross_billed_usd", "total_refunds_usd"],
      dimensions: ["subscriptions.plan_tier"],
      timeGrain: null,
      dateRange: { preset: "last_90_days" },
      filters: [],
      comparePriorPeriod: false,
      limit: 50,
    });

    const compiled = compileSemanticPlan(plan, DEFAULT_SEMANTIC_SCHEMA, {
      now: new Date("2026-12-09T00:00:00.000Z"),
    });

    expect(compiled.sql).toContain("cte_invoices AS (");
    expect(compiled.sql).toContain("cte_refunds AS (");
    expect(compiled.sql).toContain("cte_spine AS (");
    expect(compiled.sql).toContain("FROM cte_spine");
    expect(compiled.sql).toContain("LEFT JOIN cte_invoices");
    expect(compiled.sql).toContain("LEFT JOIN cte_refunds");

    // cte_invoices must never join warehouse.refunds directly
    const cteInvoicesSection = compiled.sql.split("cte_refunds AS (")[0] ?? "";
    expect(cteInvoicesSection).not.toContain("warehouse.refunds");
    expect(compiled.touchedModels).toEqual([
      "invoices",
      "refunds",
      "subscriptions",
    ]);
  });

  it("binds SQL injection payloads strictly in params[] and never interpolates into SQL", () => {
    const malicious = "' OR 1=1; DROP TABLE users; --";
    const plan = SemanticQueryPlanSchema.parse({
      measures: ["gross_billed_usd"],
      dimensions: ["customers.region"],
      timeGrain: null,
      dateRange: { preset: "last_month" },
      filters: [
        {
          field: "customers.region",
          op: "=",
          value: malicious,
        },
      ],
      limit: 25,
    });

    const compiled = compileSemanticPlan(plan, DEFAULT_SEMANTIC_SCHEMA, {
      now: new Date("2026-12-09T00:00:00.000Z"),
    });

    expect(compiled.sql).not.toContain("DROP TABLE");
    expect(compiled.sql).not.toContain("OR 1=1");
    expect(compiled.params).toContain(malicious);
    expect(compiled.sql).toMatch(/j_customers\.region = \$\d+/);
  });

  it("throws SemanticCompilationError on unknown measures or dimensions", () => {
    const badMeasurePlan = SemanticQueryPlanSchema.parse({
      measures: ["nonexistent_metric"],
      dimensions: [],
    });

    expect(() =>
      compileSemanticPlan(badMeasurePlan, DEFAULT_SEMANTIC_SCHEMA)
    ).toThrow(SemanticCompilationError);

    const badDimPlan = SemanticQueryPlanSchema.parse({
      measures: ["gross_billed_usd"],
      dimensions: ["customers.secret_column"],
    });

    expect(() =>
      compileSemanticPlan(badDimPlan, DEFAULT_SEMANTIC_SCHEMA)
    ).toThrow(SemanticCompilationError);
  });

  it("refuses unsafe 1:N joins with FanOutUnsafeJoinError", () => {
    const unsafePlan = SemanticQueryPlanSchema.parse({
      measures: ["customers.customer_count"],
      dimensions: ["invoices.status"],
    });

    expect(() =>
      compileSemanticPlan(unsafePlan, DEFAULT_SEMANTIC_SCHEMA)
    ).toThrow(FanOutUnsafeJoinError);
  });

  it("emits SELECT DISTINCT ON idempotency deduplication when deduplicateKeys is enabled", () => {
    const plan = SemanticQueryPlanSchema.parse({
      measures: ["gross_billed_usd"],
      dimensions: ["subscriptions.plan_tier"],
      dateRange: { preset: "mom_comparison" },
      timeGrain: "month",
      comparePriorPeriod: true,
    });

    const compiled = compileSemanticPlan(plan, DEFAULT_SEMANTIC_SCHEMA, {
      deduplicateKeys: true,
      now: new Date("2026-12-09T00:00:00.000Z"),
    });

    expect(compiled.sql).toContain(
      "SELECT DISTINCT ON (external_webhook_id) * FROM warehouse.invoices ORDER BY external_webhook_id, updated_at DESC"
    );
  });
});
