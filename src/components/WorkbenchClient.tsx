"use client";

import React, { useState } from "react";
import {
  Play,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  AlertOctagon,
  Sparkles,
  Database,
} from "lucide-react";
import type { SabotageFlags, SemanticQueryPlan } from "@/lib/semantic/types";
import type {
  CheckId,
  NaiveComparisonSummary,
  PipelineOutcome,
  QueryRow,
  VerificationCheckResult,
} from "@/lib/verifier/types";
import { SabotageBar } from "./SabotageBar";
import {
  CheckTimeline,
  INITIAL_CHECK_SLOTS,
  type CheckTimelineSlot,
} from "./CheckTimeline";
import { ResultTable } from "./ResultTable";
import { CodeDrawer } from "./CodeDrawer";

const EXECUTIVE_PRESETS = [
  {
    label: "Preset 1: Net MRR & Refunds (Chasm-Trap)",
    question:
      "What was Net MRR, gross billed revenue, and total refunds by plan tier over the last 90 days?",
    recommendedFlags: {
      chasmTrap: true,
      duplicateWebhook: false,
      staleEtl: false,
    },
  },
  {
    label: "Preset 2: MoM Revenue (Partial Period + Dup Webhook)",
    question:
      "What was total gross billed revenue by plan tier this month compared to last month?",
    recommendedFlags: {
      chasmTrap: false,
      duplicateWebhook: true,
      staleEtl: false,
    },
  },
  {
    label: "Preset 3: Contracted MRR by Region (Stale ETL)",
    question:
      "Show active contracted MRR and gross billed revenue by customer region last month.",
    recommendedFlags: {
      chasmTrap: false,
      duplicateWebhook: false,
      staleEtl: true,
    },
  },
] as const;

function formatUsdDelta(amount: number): string {
  const sign = amount >= 0 ? "+" : "-";
  return `${sign}${new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(amount))}`;
}

export function WorkbenchClient(): React.ReactElement {
  const [question, setQuestion] = useState<string>(EXECUTIVE_PRESETS[0].question);
  const [flags, setFlags] = useState<SabotageFlags>({
    chasmTrap: true,
    duplicateWebhook: false,
    staleEtl: false,
  });
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [semanticVersion, setSemanticVersion] = useState<number | null>(null);
  const [semanticPlan, setSemanticPlan] = useState<SemanticQueryPlan | null>(null);
  const [compiledSql, setCompiledSql] = useState<string | null>(null);

  const [naiveSql, setNaiveSql] = useState<string | null>(null);
  const [naiveRows, setNaiveRows] = useState<QueryRow[] | null>(null);
  const [naiveDurationMs, setNaiveDurationMs] = useState<number | null>(null);
  const [naiveError, setNaiveError] = useState<string | null>(null);

  const [mgRows, setMgRows] = useState<QueryRow[] | null>(null);
  const [checkSlots, setCheckSlots] = useState<CheckTimelineSlot[]>(
    INITIAL_CHECK_SLOTS
  );
  const [outcome, setOutcome] = useState<PipelineOutcome | null>(null);
  const [showRawWhenReconciled, setShowRawWhenReconciled] = useState(false);
  const [auditLogId, setAuditLogId] = useState<string | null>(null);

  async function executeQuery(
    overrideQuestion?: string,
    overrideFlags?: SabotageFlags
  ): Promise<void> {
    const q = (overrideQuestion ?? question).trim();
    const activeFlags = overrideFlags ?? flags;
    if (!q || running) {
      return;
    }

    setRunning(true);
    setErrorMsg(null);
    setStatusMessage("Connecting to MetricGate verification stream...");
    setSemanticVersion(null);
    setSemanticPlan(null);
    setCompiledSql(null);
    setNaiveSql(null);
    setNaiveRows(null);
    setNaiveDurationMs(null);
    setNaiveError(null);
    setMgRows(null);
    setOutcome(null);
    setAuditLogId(null);
    setShowRawWhenReconciled(false);
    setCheckSlots(INITIAL_CHECK_SLOTS.map((s) => ({ ...s })));

    try {
      const response = await fetch("/api/query/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          sabotage: activeFlags,
        }),
      });

      if (!response.ok || !response.body) {
        const errJson = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(errJson?.error ?? `HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const lines = frame.split("\n");
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) {
            continue;
          }
          const payload = JSON.parse(dataLines.join("\n")) as Record<
            string,
            unknown
          >;

          switch (eventName) {
            case "status": {
              setStatusMessage(
                typeof payload["message"] === "string"
                  ? payload["message"]
                  : null
              );
              break;
            }
            case "plan_compiled": {
              setSemanticVersion(
                typeof payload["semanticVersion"] === "number"
                  ? payload["semanticVersion"]
                  : null
              );
              setSemanticPlan(
                (payload["semanticPlan"] as SemanticQueryPlan | undefined) ?? null
              );
              setCompiledSql(
                typeof payload["compiledSql"] === "string"
                  ? payload["compiledSql"]
                  : null
              );
              setNaiveSql(
                typeof payload["naiveSql"] === "string"
                  ? payload["naiveSql"]
                  : null
              );
              break;
            }
            case "naive_result": {
              setNaiveRows((payload["rows"] as QueryRow[] | undefined) ?? []);
              setNaiveDurationMs(
                typeof payload["durationMs"] === "number"
                  ? payload["durationMs"]
                  : null
              );
              setNaiveError(
                typeof payload["error"] === "string" ? payload["error"] : null
              );
              break;
            }
            case "metricgate_preliminary": {
              setMgRows((payload["rows"] as QueryRow[] | undefined) ?? []);
              setStatusMessage("Running 5-stage Pre-Action Verification Engine...");
              break;
            }
            case "check_start": {
              const checkId = payload["id"] as CheckId;
              setCheckSlots((prev) =>
                prev.map((slot) =>
                  slot.id === checkId ? { ...slot, state: "running" } : slot
                )
              );
              break;
            }
            case "check_result": {
              const check = payload as unknown as VerificationCheckResult;
              setCheckSlots((prev) =>
                prev.map((slot) =>
                  slot.id === check.id
                    ? { ...slot, state: "done", result: check }
                    : slot
                )
              );
              break;
            }
            case "verdict": {
              const verdictOutcome = payload as unknown as PipelineOutcome;
              setOutcome(verdictOutcome);
              setStatusMessage(null);
              break;
            }
            case "done": {
              setAuditLogId(
                typeof payload["auditLogId"] === "string"
                  ? payload["auditLogId"]
                  : null
              );
              setStatusMessage(null);
              break;
            }
            case "error_event": {
              setErrorMsg(
                typeof payload["error"] === "string"
                  ? payload["error"]
                  : "Unknown stream error"
              );
              setStatusMessage(null);
              break;
            }
          }
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Query execution failed.");
      setStatusMessage(null);
    } finally {
      setRunning(false);
    }
  }

  const comparison: NaiveComparisonSummary | null = outcome?.naiveComparison ?? null;
  const hasReconciled = Boolean(outcome?.reconciledData);
  const displayedMgRows =
    hasReconciled && !showRawWhenReconciled
      ? outcome?.reconciledData ?? []
      : outcome?.data ?? mgRows ?? [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Pre-Action Metric Verification Workbench
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            Side-by-side live PostgreSQL execution comparing{" "}
            <span className="text-zinc-200">Naive Text-to-SQL</span> against{" "}
            <span className="text-emerald-400">
              MetricGate&apos;s CTE-Isolated Semantic Compiler + 5-Check Verifier
            </span>
            .
          </p>
        </div>
        {semanticVersion !== null && (
          <div className="inline-flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300">
            <Database className="h-3.5 w-3.5 text-emerald-400" />
            <span>Semantic Schema v{semanticVersion}</span>
            {outcome && (
              <span className="text-zinc-500">· {outcome.executionMs}ms</span>
            )}
          </div>
        )}
      </div>

      {/* Sabotage Controls */}
      <SabotageBar flags={flags} onChange={setFlags} disabled={running} />

      {/* Query Bar + One-Click Presets */}
      <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <div className="flex flex-wrap gap-2">
          {EXECUTIVE_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={running}
              onClick={() => {
                setQuestion(preset.question);
                setFlags(preset.recommendedFlags);
                void executeQuery(preset.question, preset.recommendedFlags);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-200 disabled:opacity-50"
            >
              <Sparkles className="h-3 w-3 text-emerald-400" />
              <span>{preset.label}</span>
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeQuery();
          }}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask an executive SaaS revenue, MRR, or refund question..."
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 focus:border-emerald-500/60 focus:outline-none"
          />
          <button
            type="submit"
            disabled={running || question.trim().length < 3}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-5 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Verifying...</span>
              </>
            ) : (
              <>
                <Play className="h-4 w-4 fill-current" />
                <span>Run Comparison</span>
              </>
            )}
          </button>
        </form>

        {statusMessage && (
          <div className="flex items-center gap-2 font-mono text-[11px] text-sky-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{statusMessage}</span>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
            {errorMsg}
          </div>
        )}
      </section>

      {/* Split-Screen Comparison */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* LEFT COLUMN: Naive Text-to-SQL */}
        <section className="flex flex-col gap-4 rounded-xl border border-zinc-800 bg-zinc-900/30 p-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Naive Text-to-SQL
              </h2>
              <p className="text-[11px] text-zinc-400">
                Raw view DDL prompt only · No semantic layer · No pre-action checks
              </p>
            </div>
            {naiveDurationMs !== null && (
              <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                {naiveDurationMs}ms
              </span>
            )}
          </div>

          {comparison &&
            comparison.divergenceDetected &&
            comparison.deltaUsd !== null &&
            comparison.deltaPct !== null && (
              <div className="flex items-start gap-2.5 rounded-lg border border-red-500/60 bg-red-500/15 p-3">
                <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <div className="space-y-0.5">
                  <div className="font-mono text-xs font-semibold text-red-200">
                    SILENT ERROR DETECTED: {formatUsdDelta(comparison.deltaUsd)} (
                    {comparison.deltaPct >= 0 ? "+" : ""}
                    {comparison.deltaPct.toFixed(1)}%) vs. Verified
                  </div>
                  <p className="text-[11px] text-red-300/90">
                    Metric compared: <code className="font-mono">{comparison.primaryMeasure}</code>{" "}
                    (Naive total:{" "}
                    <span className="font-mono">
                      ${comparison.naiveTotal?.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                    </span>{" "}
                    vs. Verified:{" "}
                    <span className="font-mono">
                      ${comparison.verifiedTotal?.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                    </span>
                    ).
                  </p>
                </div>
              </div>
            )}

          {naiveError && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              Naive SQL execution failed: {naiveError}
            </div>
          )}

          {naiveRows ? (
            <ResultTable
              rows={naiveRows}
              emptyMessage="Naive SQL returned 0 rows."
            />
          ) : (
            <div className="rounded-lg border border-dashed border-zinc-800 p-8 text-center text-xs text-zinc-500">
              Run a query to inspect Naive Text-to-SQL output.
            </div>
          )}

          {naiveSql && (
            <CodeDrawer
              title="Naive Generated SQL"
              code={naiveSql}
              language="sql"
              defaultOpen={false}
            />
          )}
        </section>

        {/* RIGHT COLUMN: MetricGate */}
        <section className="flex flex-col gap-4 rounded-xl border border-zinc-800 bg-zinc-900/30 p-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                MetricGate Engine
              </h2>
              <p className="text-[11px] text-zinc-400">
                CTE-isolated SQL compiler + 5-stage real-time verification
              </p>
            </div>
            {auditLogId && (
              <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                Audit: {auditLogId.slice(0, 8)}
              </span>
            )}
          </div>

          {/* Verdict Banner */}
          {outcome && (
            <div
              className={`rounded-lg border p-3.5 ${
                outcome.verdict === "VERIFIED"
                  ? "border-emerald-500/40 bg-emerald-500/10"
                  : outcome.verdict === "WARN"
                    ? "border-amber-500/50 bg-amber-500/10"
                    : "border-red-500/50 bg-red-500/15"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {outcome.verdict === "VERIFIED" ? (
                    <ShieldCheck className="h-5 w-5 text-emerald-400" />
                  ) : outcome.verdict === "WARN" ? (
                    <ShieldAlert className="h-5 w-5 text-amber-400" />
                  ) : (
                    <ShieldX className="h-5 w-5 text-red-400" />
                  )}
                  <span
                    className={`font-mono text-xs font-bold uppercase tracking-wider ${
                      outcome.verdict === "VERIFIED"
                        ? "text-emerald-300"
                        : outcome.verdict === "WARN"
                          ? "text-amber-300"
                          : "text-red-300"
                    }`}
                  >
                    VERDICT: {outcome.verdict}
                  </span>
                </div>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-200">
                {outcome.caveat}
              </p>
              <p className="mt-1.5 text-[11px] text-zinc-400">
                <span className="font-semibold text-zinc-300">
                  Recommended Action:
                </span>{" "}
                {outcome.recommendedAction}
              </p>
            </div>
          )}

          {/* Live-Streaming 5-Check Timeline */}
          <CheckTimeline slots={checkSlots} />

          {/* Result Table (with Reconciled toggle when Duplicate Webhook triggers) */}
          {(mgRows || outcome) && (
            <div className="space-y-2">
              {hasReconciled && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
                  <span className="text-[11px] font-medium text-emerald-200">
                    Auto-reconciled using{" "}
                    <code className="font-mono">SELECT DISTINCT ON (external_webhook_id)</code>
                  </span>
                  <div className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setShowRawWhenReconciled(false)}
                      className={`rounded px-2 py-0.5 transition ${
                        !showRawWhenReconciled
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Reconciled
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRawWhenReconciled(true)}
                      className={`rounded px-2 py-0.5 transition ${
                        showRawWhenReconciled
                          ? "bg-red-500/20 text-red-300"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Raw (Blocked)
                    </button>
                  </div>
                </div>
              )}

              <ResultTable rows={displayedMgRows} />
            </div>
          )}

          {/* Drawers */}
          <div className="space-y-2">
            {semanticPlan && (
              <CodeDrawer
                title="Semantic Query Plan (JSON)"
                code={JSON.stringify(semanticPlan, null, 2)}
                language="json"
              />
            )}
            {compiledSql && (
              <CodeDrawer
                title="Compiled Fan-Out-Safe CTE SQL"
                code={compiledSql}
                language="sql"
              />
            )}
            {outcome?.reconciledSql && (
              <CodeDrawer
                title="Reconciled Deduplicated CTE SQL"
                code={outcome.reconciledSql}
                language="sql"
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
