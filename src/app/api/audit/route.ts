import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { auditLogs, semanticVersions } from "@/db/schema";
import { getActiveSemanticContext } from "@/lib/semantic/workspace";
import { VerdictSchema } from "@/lib/verifier/types";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const ctx = await getActiveSemanticContext();
    const url = new URL(request.url);
    const limitParam = Number(url.searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(200, Math.floor(limitParam)))
      : 50;

    const verdictParam = url.searchParams.get("verdict");
    const parsedVerdict = verdictParam
      ? VerdictSchema.safeParse(verdictParam)
      : null;

    const conditions = [eq(auditLogs.workspaceId, ctx.workspaceId)];
    if (parsedVerdict?.success) {
      conditions.push(eq(auditLogs.verdict, parsedVerdict.data));
    }

    const db = getDb();
    const logs = await db
      .select({
        id: auditLogs.id,
        actorType: auditLogs.actorType,
        actorId: auditLogs.actorId,
        question: auditLogs.question,
        semanticVersionId: auditLogs.semanticVersionId,
        versionNumber: semanticVersions.versionNumber,
        semanticPlanJson: auditLogs.semanticPlanJson,
        compiledSql: auditLogs.compiledSql,
        naiveSql: auditLogs.naiveSql,
        sabotageFlagsJson: auditLogs.sabotageFlagsJson,
        checksJson: auditLogs.checksJson,
        verdict: auditLogs.verdict,
        caveat: auditLogs.caveat,
        executionMs: auditLogs.executionMs,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .innerJoin(
        semanticVersions,
        eq(auditLogs.semanticVersionId, semanticVersions.id)
      )
      .where(and(...conditions))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);

    // Explicitly expose only GET (audit_logs is strictly immutable)
    return NextResponse.json({
      logs,
      count: logs.length,
    });
  } catch (err) {
    console.error("GET /api/audit error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to fetch audit logs." },
      { status: 500 }
    );
  }
}

export async function POST(): Promise<NextResponse> {
  return NextResponse.json(
    { error: "Audit log is immutable; manual writes are forbidden." },
    { status: 405 }
  );
}
