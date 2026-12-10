"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  GitBranch,
  CheckCircle2,
  AlertCircle,
  Lock,
  Upload,
  Loader2,
} from "lucide-react";
import { SemanticSchemaDef, type SemanticSchema } from "@/lib/semantic/types";

interface SemanticVersionRecord {
  id: string;
  versionNumber: number;
  schemaJson: SemanticSchema;
  diffSummary: string;
  isActive: boolean;
  createdAt: string;
}

interface SessionUser {
  id: string;
  email: string;
  role: "admin" | "analyst";
}

interface DiffLine {
  type: "same" | "added" | "removed";
  text: string;
}

function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const result: DiffLine[] = [];

  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i++) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a && b !== undefined) {
      result.push({ type: "same", text: b });
    } else {
      if (b !== undefined && !afterSet.has(b)) {
        result.push({ type: "removed", text: b });
      }
      if (a !== undefined && !beforeSet.has(a)) {
        result.push({ type: "added", text: a });
      }
    }
  }
  return result.slice(0, 300);
}

export function SchemaEditorClient(): React.ReactElement {
  const [versions, setVersions] = useState<SemanticVersionRecord[]>([]);
  const [activeVersion, setActiveVersion] =
    useState<SemanticVersionRecord | null>(null);
  const [selectedVersion, setSelectedVersion] =
    useState<SemanticVersionRecord | null>(null);
  const [editorText, setEditorText] = useState("");
  const [diffSummary, setDiffSummary] = useState("");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [publishFeedback, setPublishFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  async function loadAll(): Promise<void> {
    setLoading(true);
    setLoadError(null);
    try {
      const [schemaRes, meRes] = await Promise.all([
        fetch("/api/schema", { cache: "no-store" }),
        fetch("/api/auth/me", { cache: "no-store" }),
      ]);

      const meData = (await meRes.json()) as { user?: SessionUser | null };
      setUser(meData.user ?? null);

      if (!schemaRes.ok) {
        const err = (await schemaRes.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(err?.error ?? "Failed to load semantic versions.");
      }

      const schemaData = (await schemaRes.json()) as {
        activeVersion: SemanticVersionRecord | null;
        versions: SemanticVersionRecord[];
      };

      setVersions(schemaData.versions);
      setActiveVersion(schemaData.activeVersion);
      const initial = schemaData.activeVersion ?? schemaData.versions[0] ?? null;
      setSelectedVersion(initial);
      if (initial) {
        setEditorText(JSON.stringify(initial.schemaJson, null, 2));
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Failed to load semantic schema."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const zodValidation = useMemo(() => {
    if (!editorText.trim()) {
      return { valid: false, error: "Schema JSON cannot be empty." };
    }
    try {
      const parsed: unknown = JSON.parse(editorText);
      const res = SemanticSchemaDef.safeParse(parsed);
      if (res.success) {
        return { valid: true, parsed: res.data, error: null };
      }
      return {
        valid: false,
        error: res.error.issues
          .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
          .join(" | "),
      };
    } catch (err) {
      return {
        valid: false,
        error: err instanceof Error ? err.message : "Invalid JSON syntax.",
      };
    }
  }, [editorText]);

  const activeJsonText = useMemo(
    () =>
      activeVersion ? JSON.stringify(activeVersion.schemaJson, null, 2) : "",
    [activeVersion]
  );

  const diffLines = useMemo(
    () => computeLineDiff(activeJsonText, editorText),
    [activeJsonText, editorText]
  );

  const hasDiffChanges = diffLines.some((d) => d.type !== "same");
  const isAdmin = user?.role === "admin";

  async function handlePublish(): Promise<void> {
    if (!isAdmin || !zodValidation.valid || !zodValidation.parsed) {
      return;
    }
    setPublishing(true);
    setPublishFeedback(null);
    try {
      const res = await fetch("/api/schema", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          schemaJson: zodValidation.parsed,
          diffSummary:
            diffSummary.trim() || "Updated governed semantic model definition",
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        version?: SemanticVersionRecord;
      };
      if (!res.ok) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setDiffSummary("");
      setPublishFeedback({
        type: "success",
        message: `Published Semantic Schema v${data.version?.versionNumber ?? ""} as active version.`,
      });
      await loadAll();
    } catch (err) {
      setPublishFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Publish failed.",
      });
    } finally {
      setPublishing(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-xs text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading semantic schema versions...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-200">
        {loadError}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Governed Semantic Schema Registry
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            Versioned models, measures, derived expressions, and fan-out-safe join graph.
          </p>
        </div>
        {activeVersion && (
          <div className="inline-flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300">
            <GitBranch className="h-3.5 w-3.5" />
            <span>Active: v{activeVersion.versionNumber}</span>
          </div>
        )}
      </div>

      {!isAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              {user
                ? `Signed in as ${user.email} (${user.role}). Read-only mode: only workspace admins can publish new semantic schema versions.`
                : "Read-only preview mode. Sign in as an Admin to publish semantic schema versions."}
            </span>
          </div>
          {!user && (
            <Link
              href="/login"
              className="rounded border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-500/30"
            >
              Sign In
            </Link>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Version History Sidebar */}
        <aside className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 lg:col-span-3">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Version History ({versions.length})
          </h2>
          <div className="space-y-1.5">
            {versions.map((ver) => {
              const isSelected = selectedVersion?.id === ver.id;
              return (
                <button
                  key={ver.id}
                  type="button"
                  onClick={() => {
                    setSelectedVersion(ver);
                    setEditorText(JSON.stringify(ver.schemaJson, null, 2));
                  }}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    isSelected
                      ? "border-emerald-500/50 bg-emerald-500/10"
                      : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-zinc-100">
                      v{ver.versionNumber}
                    </span>
                    {ver.isActive && (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        ACTIVE
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-zinc-400">
                    {ver.diffSummary}
                  </p>
                  <span className="mt-1 block font-mono text-[10px] text-zinc-500">
                    {new Date(ver.createdAt).toLocaleString()}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* JSON Editor + Live Zod Validation + Diff */}
        <div className="space-y-4 lg:col-span-9">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-200">
                Schema JSON Editor
              </span>
              {zodValidation.valid ? (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Valid SemanticSchema (Zod passed)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-red-400">
                  <AlertCircle className="h-3.5 w-3.5" />
                  {zodValidation.error}
                </span>
              )}
            </div>

            <textarea
              value={editorText}
              onChange={(e) => setEditorText(e.target.value)}
              spellCheck={false}
              rows={20}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 focus:border-emerald-500/60 focus:outline-none"
            />

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={diffSummary}
                onChange={(e) => setDiffSummary(e.target.value)}
                disabled={!isAdmin || publishing}
                placeholder="Change summary (e.g., Added net_retention_pct derived measure)"
                className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                disabled={!isAdmin || !zodValidation.valid || publishing}
                onClick={() => void handlePublish()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {publishing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>Publish New Version</span>
              </button>
            </div>

            {publishFeedback && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  publishFeedback.type === "success"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                    : "border-red-500/40 bg-red-500/10 text-red-200"
                }`}
              >
                {publishFeedback.message}
              </div>
            )}
          </div>

          {/* Diff vs Active Version */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold text-zinc-200">
                Line Diff vs. Active Version (v{activeVersion?.versionNumber ?? 1})
              </h3>
              <span className="font-mono text-[11px] text-zinc-400">
                {hasDiffChanges ? "Modified" : "Identical to active schema"}
              </span>
            </div>
            <div className="max-h-64 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px]">
              {diffLines.map((line, idx) => (
                <div
                  key={idx}
                  className={`whitespace-pre px-2 py-0.5 ${
                    line.type === "added"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : line.type === "removed"
                        ? "bg-red-500/15 text-red-300"
                        : "text-zinc-500"
                  }`}
                >
                  {line.type === "added" ? "+ " : line.type === "removed" ? "- " : "  "}
                  {line.text}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
