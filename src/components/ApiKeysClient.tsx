"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  KeyRound,
  Plus,
  Trash2,
  Copy,
  Check,
  Terminal,
  Lock,
  Loader2,
  Play,
} from "lucide-react";

interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  role: "analyst";
  rateLimitPerMin: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export function ApiKeysClient(): React.ReactElement {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [role, setRole] = useState<"admin" | "analyst" | null>(null);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [loading, setLoading] = useState(true);

  const [newName, setNewName] = useState("CI Financial Gate");
  const [rateLimit, setRateLimit] = useState(20);
  const [creating, setCreating] = useState(false);
  const [createdRawKey, setCreatedRawKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [origin, setOrigin] = useState("http://localhost:3000");

  // Live cURL tester state
  const [testBearer, setTestBearer] = useState("");
  const [testQuestion, setTestQuestion] = useState(
    "What was Net MRR by plan tier over the last 90 days?"
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
    void loadKeys();
  }, []);

  async function loadKeys(): Promise<void> {
    setLoading(true);
    setActionError(null);
    try {
      const res = await fetch("/api/api-keys", { cache: "no-store" });
      if (res.status === 401) {
        setUnauthenticated(true);
        setLoading(false);
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        keys: ApiKeyRecord[];
        role: "admin" | "analyst";
      };
      setUnauthenticated(false);
      setKeys(data.keys);
      setRole(data.role);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to load API keys."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateKey(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (role !== "admin" || creating) {
      return;
    }
    setCreating(true);
    setActionError(null);
    try {
      const res = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName,
          rateLimitPerMin: rateLimit,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        rawKey?: string;
      };
      if (!res.ok || !data.rawKey) {
        throw new Error(data.error ?? "Failed to create key.");
      }
      setCreatedRawKey(data.rawKey);
      setTestBearer(data.rawKey);
      await loadKeys();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to create key.");
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: string): Promise<void> {
    setActionError(null);
    try {
      const res = await fetch(`/api/api-keys?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(data?.error ?? `HTTP ${res.status}`);
      }
      await loadKeys();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Revoke failed.");
    }
  }

  async function handleRunHeadlessTest(): Promise<void> {
    if (!testBearer.trim() || testing) {
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/v1/query", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${testBearer.trim()}`,
        },
        body: JSON.stringify({
          question: testQuestion,
          sabotage: {
            chasmTrap: false,
            duplicateWebhook: false,
            staleEtl: false,
          },
        }),
      });
      const data: unknown = await res.json();
      setTestResult(JSON.stringify(data, null, 2));
    } catch (err) {
      setTestResult(
        JSON.stringify(
          { error: err instanceof Error ? err.message : "Request failed" },
          null,
          2
        )
      );
    } finally {
      setTesting(false);
    }
  }

  const activeBearerDisplay = createdRawKey ?? (testBearer || "mg_live_YOUR_API_KEY");
  const curlCommand = `curl -X POST "${origin}/api/v1/query" \\\n  -H "Authorization: Bearer ${activeBearerDisplay}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"question": "${testQuestion.replace(/"/g, '\\"')}", "sabotage": {"chasmTrap": false, "duplicateWebhook": false, "staleEtl": false}}'`;

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-xs text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading headless API key registry...</span>
      </div>
    );
  }

  if (unauthenticated) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-zinc-800 bg-zinc-900/50 p-6 text-center space-y-3">
        <Lock className="mx-auto h-8 w-8 text-amber-400" />
        <h1 className="text-base font-semibold text-zinc-100">
          Authentication Required for API Key Management
        </h1>
        <p className="text-xs text-zinc-400">
          Sign in as an Admin to mint or revoke Bearer API keys, or sign in as an
          Analyst to verify read-only RBAC enforcement.
        </p>
        <Link
          href="/login"
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
        >
          Go to Sign In
        </Link>
      </div>
    );
  }

  const isAdmin = role === "admin";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
          Headless Verification API (<code className="font-mono text-base text-emerald-400">/api/v1/query</code>)
        </h1>
        <p className="mt-1 text-xs text-zinc-400">
          SHA-256 hashed Bearer tokens with PostgreSQL sliding-minute rate limiting for
          autonomous AI agents and CI/CD pipelines.
        </p>
      </div>

      {!isAdmin && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <Lock className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            Analyst role detected: key creation and revocation are restricted to Admins (enforced server-side via 403 Forbidden).
          </span>
        </div>
      )}

      {actionError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
          {actionError}
        </div>
      )}

      {/* Newly Created Raw Key Callout (Displayed Once) */}
      {createdRawKey && (
        <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-300">
              API Key Created — Copy Now (Shown Once)
            </span>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(createdRawKey);
                setCopiedKey(true);
                setTimeout(() => setCopiedKey(false), 1500);
              }}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-zinc-950 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-zinc-900"
            >
              {copiedKey ? (
                <>
                  <Check className="h-3 w-3" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy Key</span>
                </>
              )}
            </button>
          </div>
          <code className="block rounded border border-emerald-500/30 bg-zinc-950 px-3 py-2 font-mono text-xs text-emerald-200">
            {createdRawKey}
          </code>
        </div>
      )}

      {/* Create Key Form (Admin) */}
      {isAdmin && (
        <form
          onSubmit={handleCreateKey}
          className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:flex-row sm:items-end"
        >
          <div className="flex-1 space-y-1">
            <label className="text-[11px] font-medium text-zinc-400">
              Key Label
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
          <div className="w-full space-y-1 sm:w-44">
            <label className="text-[11px] font-medium text-zinc-400">
              Rate Limit (req/min)
            </label>
            <input
              type="number"
              min={1}
              max={600}
              value={rateLimit}
              onChange={(e) => setRateLimit(Number(e.target.value))}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{creating ? "Minting..." : "Create API Key"}</span>
          </button>
        </form>
      )}

      {/* Keys Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/40">
        <table className="min-w-full divide-y divide-zinc-800 text-left text-xs">
          <thead className="bg-zinc-900/80">
            <tr>
              <th className="px-4 py-2.5 font-medium text-zinc-400">Name</th>
              <th className="px-4 py-2.5 font-medium text-zinc-400">Prefix</th>
              <th className="px-4 py-2.5 font-medium text-zinc-400">Rate Limit</th>
              <th className="px-4 py-2.5 font-medium text-zinc-400">Last Used</th>
              <th className="px-4 py-2.5 font-medium text-zinc-400">Status</th>
              {isAdmin && (
                <th className="px-4 py-2.5 text-right font-medium text-zinc-400">
                  Action
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {keys.length === 0 ? (
              <tr>
                <td
                  colSpan={isAdmin ? 6 : 5}
                  className="px-4 py-8 text-center text-zinc-500"
                >
                  No API keys issued yet.
                </td>
              </tr>
            ) : (
              keys.map((k) => (
                <tr key={k.id} className="hover:bg-zinc-900/50">
                  <td className="px-4 py-2.5 font-medium text-zinc-200">
                    <div className="flex items-center gap-2">
                      <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
                      <span>{k.name}</span>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-zinc-300">
                    {k.keyPrefix}...
                  </td>
                  <td className="px-4 py-2.5 font-mono text-zinc-300">
                    {k.rateLimitPerMin}/min
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-400">
                    {k.lastUsedAt
                      ? new Date(k.lastUsedAt).toLocaleString()
                      : "Never"}
                  </td>
                  <td className="px-4 py-2.5">
                    {k.revokedAt ? (
                      <span className="rounded bg-red-500/15 px-2 py-0.5 font-mono text-[10px] text-red-300">
                        REVOKED
                      </span>
                    ) : (
                      <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                        ACTIVE
                      </span>
                    )}
                  </td>
                  {isAdmin && (
                    <td className="px-4 py-2.5 text-right">
                      {!k.revokedAt && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(k.id)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-red-400 hover:border-red-500/40 hover:bg-red-500/10"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Live cURL Command + Interactive Tester */}
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Live cURL & Headless API Tester
            </h2>
          </div>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(curlCommand);
              setCopiedCurl(true);
              setTimeout(() => setCopiedCurl(false), 1500);
            }}
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-zinc-700"
          >
            {copiedCurl ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-400">Copied cURL</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Copy cURL</span>
              </>
            )}
          </button>
        </div>

        <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
          {curlCommand}
        </pre>

        <div className="grid gap-3 sm:grid-cols-2">
          <input
            type="text"
            value={testBearer}
            onChange={(e) => setTestBearer(e.target.value)}
            placeholder="Paste raw Bearer key (mg_live_...)"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-500 focus:border-emerald-500/60 focus:outline-none"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={testQuestion}
              onChange={(e) => setTestQuestion(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
            />
            <button
              type="button"
              disabled={!testBearer.trim() || testing}
              onClick={() => void handleRunHeadlessTest()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              <span>Send</span>
            </button>
          </div>
        </div>

        {testResult && (
          <pre className="max-h-80 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
            {testResult}
          </pre>
        )}
      </section>
    </div>
  );
}
