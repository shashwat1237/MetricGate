import { describe, expect, it } from "vitest";
import {
  evaluatePartialPeriod,
  evaluateReconciliationDrift,
} from "@/lib/verifier/checks";
import { computeFinalVerdict } from "@/lib/verifier/pipeline";
import type { VerificationCheckResult } from "@/lib/verifier/types";

function makeCheck(
  id: VerificationCheckResult["id"],
  severity: VerificationCheckResult["severity"]
): VerificationCheckResult {
  return {
    id,
    name: id,
    status: severity === "CRITICAL" ? "FAIL" : severity === "WARN" ? "WARN" : "PASS",
    severity,
    summary: "test",
    details: {},
    durationMs: 1,
  };
}

describe("Pre-Action Verification Engine", () => {
  it("enforces deterministic policy gate so LLM cannot downgrade CRITICAL or WARN", () => {
    const checksWithCritical = [
      makeCheck("fanout_grain_guard", "CRITICAL"),
      makeCheck("freshness_null_guard", "INFO"),
      makeCheck("reconciliation_guard", "INFO"),
      makeCheck("partial_period_guard", "INFO"),
    ];
    expect(computeFinalVerdict(checksWithCritical, "VERIFIED")).toBe("BLOCKED");
    expect(computeFinalVerdict(checksWithCritical, "WARN")).toBe("BLOCKED");

    const checksWithWarn = [
      makeCheck("fanout_grain_guard", "INFO"),
      makeCheck("freshness_null_guard", "WARN"),
      makeCheck("reconciliation_guard", "INFO"),
      makeCheck("partial_period_guard", "INFO"),
    ];
    expect(computeFinalVerdict(checksWithWarn, "VERIFIED")).toBe("WARN");

    const cleanChecks = [
      makeCheck("fanout_grain_guard", "INFO"),
      makeCheck("freshness_null_guard", "INFO"),
      makeCheck("reconciliation_guard", "INFO"),
      makeCheck("partial_period_guard", "INFO"),
    ];
    expect(computeFinalVerdict(cleanChecks, "VERIFIED")).toBe("VERIFIED");
    expect(computeFinalVerdict(cleanChecks, "WARN")).toBe("WARN");
    expect(computeFinalVerdict(cleanChecks, "BLOCKED")).toBe("BLOCKED");
  });

  it("detects partial-period traps (<90% elapsed -> isPartial true; 100% -> false)", () => {
    const partial = evaluatePartialPeriod({
      elapsedDays: 9,
      totalDaysInPeriod: 31,
      periodLabel: "month (Dec 2026)",
    });
    expect(partial.isPartial).toBe(true);
    expect(partial.coveragePct).toBeLessThan(90);
    expect(partial.message).toContain("9 of 31 days");

    const complete = evaluatePartialPeriod({
      elapsedDays: 30,
      totalDaysInPeriod: 30,
      periodLabel: "month (Nov 2026)",
    });
    expect(complete.isPartial).toBe(false);
    expect(complete.coveragePct).toBe(100);
  });

  it("evaluates reconciliation drift accurately (0.00% pass vs 12% fan-out fail)", () => {
    const pass = evaluateReconciliationDrift([
      {
        measureName: "gross_billed_usd",
        groupedSum: 125000.5,
        ungroupedTotal: 125000.5,
      },
      {
        measureName: "total_refunds_usd",
        groupedSum: 4200.25,
        ungroupedTotal: 4200.25,
      },
    ]);
    expect(pass.passed).toBe(true);
    expect(pass.maxDriftPct).toBe(0);

    const fail = evaluateReconciliationDrift([
      {
        measureName: "gross_billed_usd",
        groupedSum: 112000,
        ungroupedTotal: 100000,
      },
    ]);
    expect(fail.passed).toBe(false);
    expect(fail.maxDriftPct).toBe(12);
  });
});
