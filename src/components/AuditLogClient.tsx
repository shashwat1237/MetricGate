"use client";

import React, { useEffect, useState } from "react";
import {
  ScrollText,
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  ChevronDown,
  ChevronRight,
  Lock,
  Loader2,
  RefreshCw,
} from "lucide-react";
import type { SabotageFlags, SemanticQueryPlan } from "@/lib/semantic/types";
import type { Verdict, VerificationCheckResult } from "@/lib/verifier/types";

interface AuditLogEntry {
  id: string;
  actorType: "demo" | "user" | "api_key";
  actorId: string;
  question: string;
  versionNumber: number;
  semanticPlanJson: SemanticQueryPlan | null;
  compiledSql: string | null;
  naiveSql: string | null;
  sabotageFlagsJson: SabotageFlags;
  checksJson: VerificationCheckResult[];
  verdict: Verdict;
  caveat: string;
  executionMs: number;
  createdAt: string;
}

export function AuditLogClient(): React.ReactElement {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [filter, setFilter] = useState<"ALL" | Verdict>("ALL");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadLogs(verdictFilter: "ALL" | Verdict): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const qs =
        verdictFilter === "ALL"
          ? "?limit=50"
          : `?limit=50&verdict=${verdictFilter}`;
      const res = await fetch(`/api/audit${qs}`, { cache: "no-store" });
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(d?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { logs: AuditLogEntry[] };
      setLogs(data.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load audit log.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadLogs(filter);
  }, [filter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Immutable Verification Audit Ledger
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            Every Workbench and Headless API query is cryptographically logged with checks, sabotage state, and verdict.
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-[11px] text-zinc-300">
          <Lock className="h-3.5 w-3.5 text-emerald-400" />
          <span>Append-Only · No Update / Delete</span>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {(["ALL", "VERIFIED", "WARN", "BLOCKED"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setFilter(v)}
              className={`rounded-md border px-3 py-1.5 font-mono text-[11px] transition ${
                filter === v
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
              }`}
            >
              {v}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void loadLogs(filter)}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-12 text-xs text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading audit ledger...</span>
        </div>
      ) : logs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 p-10 text-center text-xs text-zinc-500">
          <ScrollText className="mx-auto mb-2 h-6 w-6 text-zinc-600" />
          No verification runs recorded yet. Run a query in the Workbench to create an audit record.
        </div>
      ) : (
        <div className="space-y-3">
          {logs.map((entry) => {
            const isOpen = expanded[entry.id] ?? false;
            const activeSabotages = Object.entries(entry.sabotageFlagsJson)
              .filter(([, val]) => val)
              .map(([k]) => k);

            return (
              <div
                key={entry.id}
                className="rounded-xl border border-zinc-800 bg-zinc-900/40"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((prev) => ({
                      ...prev,
                      [entry.id]: !isOpen,
                    }))
                  }
                  className="flex w-full items-start justify-between gap-4 p-4 text-left hover:bg-zinc-900/60"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.verdict === "VERIFIED" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                          <ShieldCheck className="h-3 w-3" />
                          VERIFIED
                        </span>
                      ) : entry.verdict === "WARN" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                          <ShieldAlert className="h-3 w-3" />
                          WARN
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-red-300">
                          <ShieldX className="h-3 w-3" />
                          BLOCKED
                        </span>
                      )}

                      <span className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        {entry.actorType}: {entry.actorId}
                      </span>
                      <span className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        Schema v{entry.versionNumber}
                      </span>
                      {activeSabotages.length > 0 && (
                        <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                          Sabotage: {activeSabotages.join(", ")}
                        </span>
                      )}
                    </div>

                    <p className="text-xs font-medium text-zinc-100">
                      {entry.question}
                    </p>
                    <p className="text-[11px] text-zinc-400">{entry.caveat}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    <div className="text-right font-mono text-[10px] text-zinc-500">
                      <div>{new Date(entry.createdAt).toLocaleString()}</div>
                      <div>{entry.executionMs}ms</div>
                    </div>
                    {isOpen ? (
                      <ChevronDown className="h-4 w-4 text-zinc-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-zinc-400" />
                    )}
                  </div>
                </button>

                {isOpen && (
                  <div className="space-y-3 border-t border-zinc-800 p-4 text-xs">
                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                      {entry.checksJson.map((chk) => (
                        <div
                          key={chk.id}
                          className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[10px]">
                            <span className="truncate text-zinc-400" title={chk.id}>
                              {chk.id}
                            </span>
                            <span
                              className={`shrink-0 font-semibold ${
                                chk.status === "PASS"
                                  ? "text-emerald-400"
                                  : chk.status === "WARN"
                                    ? "text-amber-400"
                                    : "text-red-400"
                              }`}
                            >
                              {chk.status}
                            </span>
                          </div>
                          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-300">
                            {chk.summary}
                          </p>
                        </div>
                      ))}
                    </div>

                    {entry.compiledSql && (
                      <div>
                        <span className="mb-1 block font-mono text-[10px] uppercase text-zinc-500">
                          Compiled CTE SQL
                        </span>
                        <pre className="max-h-56 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
                          {entry.compiledSql}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
