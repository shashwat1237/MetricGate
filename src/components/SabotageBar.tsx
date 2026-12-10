"use client";

import React from "react";
import { AlertTriangle, CopyCheck, Clock } from "lucide-react";
import type { SabotageFlags } from "@/lib/semantic/types";

interface SabotageBarProps {
  flags: SabotageFlags;
  onChange: (next: SabotageFlags) => void;
  disabled?: boolean;
}

const TOGGLE_SPECS: Array<{
  key: keyof SabotageFlags;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    key: "chasmTrap",
    label: "Chasm-Trap Join",
    description:
      "Injects multi-invoice & multi-refund 1:N relationships that multiply naive SQL totals.",
    icon: AlertTriangle,
  },
  {
    key: "duplicateWebhook",
    label: "Duplicate Webhook Ingestion",
    description:
      "Injects duplicate Stripe webhook rows with identical external_webhook_id.",
    icon: CopyCheck,
  },
  {
    key: "staleEtl",
    label: "Stale ETL Lag (48h)",
    description:
      "Freezes warehouse ingestion watermark 48h behind NOW().",
    icon: Clock,
  },
];

export function SabotageBar({
  flags,
  onChange,
  disabled = false,
}: SabotageBarProps): React.ReactElement {
  const activeCount = Object.values(flags).filter(Boolean).length;

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-2 w-2 rounded-full bg-amber-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Live Warehouse Sabotage Mode (PostgreSQL Session Views)
          </h2>
        </div>
        <span className="font-mono text-[11px] text-zinc-400">
          {activeCount === 0
            ? "Clean Warehouse Baseline"
            : `${activeCount} fault${activeCount > 1 ? "s" : ""} injected via set_config()`}
        </span>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {TOGGLE_SPECS.map((spec) => {
          const Icon = spec.icon;
          const active = flags[spec.key];
          return (
            <button
              key={spec.key}
              type="button"
              disabled={disabled}
              role="switch"
              aria-checked={active}
              onClick={() =>
                onChange({
                  ...flags,
                  [spec.key]: !active,
                })
              }
              className={`flex items-start justify-between gap-3 rounded-lg border p-3 text-left transition ${
                active
                  ? "border-amber-500/50 bg-amber-500/10"
                  : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
              } ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <Icon
                    className={`h-3.5 w-3.5 ${
                      active ? "text-amber-400" : "text-zinc-500"
                    }`}
                  />
                  <span
                    className={`text-xs font-semibold ${
                      active ? "text-amber-200" : "text-zinc-200"
                    }`}
                  >
                    {spec.label}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-zinc-400">
                  {spec.description}
                </p>
              </div>

              <div
                className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                  active ? "bg-amber-500" : "bg-zinc-700"
                }`}
              >
                <span
                  className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${
                    active ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
