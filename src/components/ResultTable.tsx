"use client";

import React from "react";
import type { QueryRow } from "@/lib/verifier/types";

interface ResultTableProps {
  rows: QueryRow[];
  emptyMessage?: string;
}

function formatCell(key: string, val: QueryRow[string]): string {
  if (val === null || val === undefined) {
    return "—";
  }
  if (typeof val === "boolean") {
    return val ? "true" : "false";
  }
  if (typeof val === "number") {
    const lower = key.toLowerCase();
    if (lower.includes("pct") || lower.includes("rate")) {
      return `${val.toFixed(2)}%`;
    }
    if (
      lower.includes("usd") ||
      lower.includes("mrr") ||
      lower.includes("revenue") ||
      lower.includes("billed") ||
      lower.includes("refund") && !lower.includes("count")
    ) {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(val);
    }
    return new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 2,
    }).format(val);
  }
  if (typeof val === "string" && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
    return val.slice(0, 10);
  }
  return val;
}

export function ResultTable({
  rows,
  emptyMessage = "No rows returned.",
}: ResultTableProps): React.ReactElement {
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-center text-xs text-zinc-500">
        {emptyMessage}
      </div>
    );
  }

  const columns = Object.keys(rows[0]!);

  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950/70">
      <table className="min-w-full divide-y divide-zinc-800 text-left text-xs">
        <thead className="bg-zinc-900/80">
          <tr>
            {columns.map((col) => {
              const isNum = typeof rows[0]?.[col] === "number";
              return (
                <th
                  key={col}
                  className={`px-3 py-2 font-mono text-[11px] font-medium text-zinc-400 ${
                    isNum ? "text-right" : "text-left"
                  }`}
                >
                  {col}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/70">
          {rows.map((row, idx) => (
            <tr key={idx} className="hover:bg-zinc-900/40">
              {columns.map((col) => {
                const val = row[col];
                const isNum = typeof val === "number";
                return (
                  <td
                    key={col}
                    className={`whitespace-nowrap px-3 py-2 ${
                      isNum
                        ? "text-right font-mono tabular-nums text-zinc-100"
                        : "text-zinc-300"
                    }`}
                  >
                    {formatCell(col, val ?? null)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
