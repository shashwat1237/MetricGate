import { z } from "zod";
import { getDb } from "@/db";
import { auditLogs } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { generateNaiveSql } from "@/lib/llm/naive-sql";
import { planSemanticQuery } from "@/lib/llm/planner";
import { compileSemanticPlan } from "@/lib/semantic/compiler";
import { SabotageFlagsSchema } from "@/lib/semantic/types";
import { getActiveSemanticContext } from "@/lib/semantic/workspace";
import { runVerificationPipeline } from "@/lib/verifier/pipeline";
import type { QueryRow } from "@/lib/verifier/types";
import { PostgresWarehouseAdapter } from "@/lib/warehouse/postgres-adapter";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const StreamQueryBodySchema = z.object({
  question: z.string().trim().min(3).max(500),
  sabotage: SabotageFlagsSchema.default({
    chasmTrap: false,
    duplicateWebhook: false,
    staleEtl: false,
  }),
});

export async function POST(request: Request): Promise<Response> {
  let parsedBody: z.infer<typeof StreamQueryBodySchema>;
  try {
    const raw: unknown = await request.json();
    const res = StreamQueryBodySchema.safeParse(raw);
    if (!res.success) {
      return new Response(
        JSON.stringify({ error: "Invalid request body", issues: res.error.issues }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    parsedBody = res.data;
  } catch {
    return new Response(JSON.stringify({ error: "Malformed JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown): void => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        );
      };

      const totalStart = performance.now();

      try {
        const { question, sabotage } = parsedBody;
        send("status", {
          stage: "loading_schema",
          message: "Loading active semantic schema and generating query plans...",
        });

        const [ctx, sessionUser] = await Promise.all([
          getActiveSemanticContext(),
          getSessionUser().catch(() => null),
        ]);
        const now = new Date();
        const adapter = new PostgresWarehouseAdapter();

        // Run Semantic Planner & Naive Text-to-SQL concurrently
        const [semanticPlan, naiveSqlResult] = await Promise.all([
          planSemanticQuery(question, ctx.schema, now),
          generateNaiveSql(question, now).then(
            (sql) => ({ ok: true as const, sql }),
            (err) => ({
              ok: false as const,
              error: err instanceof Error ? err.message : String(err),
            })
          ),
        ]);

        const compiled = compileSemanticPlan(semanticPlan, ctx.schema, { now });
        const naiveSql = naiveSqlResult.ok ? naiveSqlResult.sql : null;

        send("plan_compiled", {
          semanticVersion: ctx.versionNumber,
          semanticPlan,
          compiledSql: compiled.sql,
          compiledParams: compiled.params,
          naiveSql,
          naiveGenerationError: naiveSqlResult.ok ? null : naiveSqlResult.error,
        });

        send("status", {
          stage: "executing_queries",
          message: "Executing Naive SQL and MetricGate CTE SQL in READ ONLY PostgreSQL transactions...",
        });

        const [mgExec, naiveExec] = await Promise.all([
          adapter.executeReadOnly(compiled.sql, compiled.params, sabotage),
          naiveSql
            ? adapter
                .executeReadOnly(naiveSql, [], sabotage)
                .then((res) => ({
                  ok: true as const,
                  rows: res.rows,
                  rowCount: res.rowCount,
                  durationMs: res.durationMs,
                }))
                .catch((err) => ({
                  ok: false as const,
                  error: err instanceof Error ? err.message : String(err),
                }))
            : Promise.resolve({
                ok: false as const,
                error: naiveSqlResult.ok
                  ? "No naive SQL generated"
                  : naiveSqlResult.error,
              }),
        ]);

        const naiveRows: QueryRow[] | null = naiveExec.ok ? naiveExec.rows : null;
        send("naive_result", {
          sql: naiveSql,
          rows: naiveRows ?? [],
          rowCount: naiveExec.ok ? naiveExec.rowCount : 0,
          durationMs: naiveExec.ok ? naiveExec.durationMs : 0,
          error: naiveExec.ok ? null : naiveExec.error,
        });

        send("metricgate_preliminary", {
          rows: mgExec.rows,
          rowCount: mgExec.rowCount,
          durationMs: mgExec.durationMs,
        });

        // Run real 5-check Pre-Action Verification Pipeline with live SSE callbacks
        const outcome = await runVerificationPipeline({
          adapter,
          question,
          schema: ctx.schema,
          plan: semanticPlan,
          compiled,
          primaryRows: mgExec.rows,
          naiveRows,
          flags: sabotage,
          now,
          callbacks: {
            onCheckStart(id, name) {
              send("check_start", { id, name });
            },
            onCheckResult(check) {
              send("check_result", check);
            },
          },
        });

        const totalMs = Math.round(performance.now() - totalStart);
        send("verdict", {
          ...outcome,
          executionMs: totalMs,
        });

        // Persist immutable audit log entry
        const db = getDb();
        const insertedAudit = await db
          .insert(auditLogs)
          .values({
            workspaceId: ctx.workspaceId,
            actorType: sessionUser ? "user" : "demo",
            actorId: sessionUser ? sessionUser.email : "demo_workbench",
            question,
            semanticVersionId: ctx.semanticVersionId,
            semanticPlanJson: semanticPlan,
            compiledSql: compiled.sql,
            naiveSql,
            sabotageFlagsJson: sabotage,
            checksJson: outcome.checks,
            verdict: outcome.verdict,
            caveat: outcome.caveat,
            executionMs: totalMs,
          })
          .returning({ id: auditLogs.id });

        send("done", {
          auditLogId: insertedAudit[0]?.id ?? null,
          executionMs: totalMs,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Query execution failed.";
        console.error("SSE /api/query/stream error:", err);
        send("error_event", { error: message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
