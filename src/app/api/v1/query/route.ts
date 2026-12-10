import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { auditLogs } from "@/db/schema";
import {
  authenticateApiKey,
  enforcePostgresRateLimit,
} from "@/lib/auth/api-keys";
import { planSemanticQuery } from "@/lib/llm/planner";
import { compileSemanticPlan } from "@/lib/semantic/compiler";
import { SabotageFlagsSchema } from "@/lib/semantic/types";
import { getActiveSemanticContext } from "@/lib/semantic/workspace";
import { runVerificationPipeline } from "@/lib/verifier/pipeline";
import { PostgresWarehouseAdapter } from "@/lib/warehouse/postgres-adapter";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const HeadlessQueryBodySchema = z.object({
  question: z.string().trim().min(3).max(500),
  sabotage: SabotageFlagsSchema.optional().default({
    chasmTrap: false,
    duplicateWebhook: false,
    staleEtl: false,
  }),
});

export async function POST(request: Request): Promise<NextResponse> {
  const requestId = crypto.randomUUID();
  const started = performance.now();

  try {
    const identity = await authenticateApiKey(
      request.headers.get("authorization")
    );
    if (!identity) {
      return NextResponse.json(
        {
          requestId,
          error: "Invalid, missing, or revoked Bearer API key.",
        },
        { status: 401 }
      );
    }

    const rateLimit = await enforcePostgresRateLimit(
      identity.keyHash,
      identity.rateLimitPerMin
    );
    const rateHeaders = {
      "X-RateLimit-Limit": String(rateLimit.limit),
      "X-RateLimit-Remaining": String(rateLimit.remaining),
    };

    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          requestId,
          error: `Rate limit exceeded (${rateLimit.limit} requests/minute).`,
        },
        {
          status: 429,
          headers: {
            ...rateHeaders,
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    const rawBody: unknown = await request.json().catch(() => null);
    const parsed = HeadlessQueryBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          requestId,
          error: "Invalid request payload.",
          issues: parsed.error.issues,
        },
        { status: 400, headers: rateHeaders }
      );
    }

    const { question, sabotage } = parsed.data;
    const ctx = await getActiveSemanticContext(identity.workspaceId);
    const now = new Date();
    const adapter = new PostgresWarehouseAdapter();

    const semanticPlan = await planSemanticQuery(question, ctx.schema, now);
    const compiled = compileSemanticPlan(semanticPlan, ctx.schema, { now });
    const execResult = await adapter.executeReadOnly(
      compiled.sql,
      compiled.params,
      sabotage
    );

    const outcome = await runVerificationPipeline({
      adapter,
      question,
      schema: ctx.schema,
      plan: semanticPlan,
      compiled,
      primaryRows: execResult.rows,
      flags: sabotage,
      now,
    });

    const executionMs = Math.round(performance.now() - started);

    const db = getDb();
    await db.insert(auditLogs).values({
      workspaceId: ctx.workspaceId,
      actorType: "api_key",
      actorId: `${identity.name} (${identity.keyPrefix})`,
      question,
      semanticVersionId: ctx.semanticVersionId,
      semanticPlanJson: semanticPlan,
      compiledSql: compiled.sql,
      naiveSql: null,
      sabotageFlagsJson: sabotage,
      checksJson: outcome.checks,
      verdict: outcome.verdict,
      caveat: outcome.caveat,
      executionMs,
    });

    return NextResponse.json(
      {
        requestId,
        verdict: outcome.verdict,
        caveat: outcome.caveat,
        recommendedAction: outcome.recommendedAction,
        semanticAlignmentNotes: outcome.semanticAlignmentNotes,
        semanticVersion: ctx.versionNumber,
        semanticPlan,
        compiledSql: outcome.compiledSql,
        data: outcome.data,
        reconciledData: outcome.reconciledData,
        checks: outcome.checks,
        executionMs,
      },
      { status: 200, headers: rateHeaders }
    );
  } catch (err) {
    console.error("POST /api/v1/query error:", err);
    return NextResponse.json(
      {
        requestId,
        error: err instanceof Error ? err.message : "Headless query failed.",
      },
      { status: 500 }
    );
  }
}
