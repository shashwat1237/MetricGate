"use client";

import React, { useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Circle,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import type { CheckId, VerificationCheckResult } from "@/lib/verifier/types";

export interface CheckTimelineSlot {
  id: CheckId;
  name: string;
  state: "pending" | "running" | "done";
  result?: VerificationCheckResult;
}

export const INITIAL_CHECK_SLOTS: CheckTimelineSlot[] = [
  {
    id: "fanout_grain_guard",
    name: "Fan-Out & Idempotency Guard",
    state: "pending",
  },
  {
    id: "freshness_null_guard",
    name: "Freshness SLA & Null-Spike Guard",
    state: "pending",
  },
  {
    id: "reconciliation_guard",
    name: "Canonical Reconciliation Control",
    state: "pending",
  },
  {
    id: "partial_period_guard",
    name: "Partial-Period Trap Detector",
    state: "pending",
  },
  {
    id: "adversarial_llm_verdict",
    name: "Adversarial LLM Auditor & Policy Gate",
    state: "pending",
  },
];

interface CheckTimelineProps {
  slots: CheckTimelineSlot[];
}

export function CheckTimeline({ slots }: CheckTimelineProps): React.ReactElement {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  return (
    <div className="space-y-2">
      {slots.map((slot, index) => {
        const isOpen = expanded[slot.id] ?? false;
        const result = slot.result;

        let statusBadge: React.ReactNode;
        let borderClass = "border-zinc-800 bg-zinc-950/60";

        if (slot.state === "pending") {
          statusBadge = (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-500">
              <Circle className="h-3.5 w-3.5" />
              Queued
            </span>
          );
        } else if (slot.state === "running") {
          borderClass = "border-sky-500/40 bg-sky-500/5";
          statusBadge = (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Running SQL / Audit
            </span>
          );
        } else if (result?.status === "PASS") {
          borderClass = "border-emerald-500/30 bg-emerald-500/5";
          statusBadge = (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              PASS
            </span>
          );
        } else if (result?.status === "WARN") {
          borderClass = "border-amber-500/40 bg-amber-500/5";
          statusBadge = (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              WARN
            </span>
          );
        } else {
          borderClass = "border-red-500/40 bg-red-500/5";
          statusBadge = (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-red-400">
              <XCircle className="h-3.5 w-3.5" />
              FAIL
            </span>
          );
        }

        return (
          <div
            key={slot.id}
            className={`rounded-lg border px-3 py-2.5 transition ${borderClass}`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-[11px] text-zinc-500">
                  0{index + 1}
                </span>
                <span className="truncate text-xs font-medium text-zinc-200">
                  {slot.name}
                </span>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                {result && (
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                    {result.durationMs}ms
                  </span>
                )}
                {statusBadge}
                {result && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpanded((prev) => ({
                        ...prev,
                        [slot.id]: !isOpen,
                      }))
                    }
                    className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    aria-label="Toggle check evidence"
                  >
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>

            {result && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-300">
                {result.summary}
              </p>
            )}

            {result && isOpen && (
              <pre className="mt-2 max-h-48 overflow-auto rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] leading-relaxed text-zinc-400">
                {JSON.stringify(result.details, null, 2)}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
