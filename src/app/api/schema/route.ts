import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { semanticVersions } from "@/db/schema";
import {
  ForbiddenError,
  UnauthorizedError,
  assertAdminUser,
  getSessionUser,
} from "@/lib/auth/session";
import { SemanticSchemaDef } from "@/lib/semantic/types";
import { getActiveSemanticContext } from "@/lib/semantic/workspace";

export const runtime = "nodejs";

const PublishSchemaVersionBody = z.object({
  schemaJson: SemanticSchemaDef,
  diffSummary: z.string().min(3).max(500),
});

export async function GET(): Promise<NextResponse> {
  try {
    const ctx = await getActiveSemanticContext();
    const db = getDb();

    const versions = await db
      .select({
        id: semanticVersions.id,
        versionNumber: semanticVersions.versionNumber,
        schemaJson: semanticVersions.schemaJson,
        diffSummary: semanticVersions.diffSummary,
        isActive: semanticVersions.isActive,
        createdAt: semanticVersions.createdAt,
      })
      .from(semanticVersions)
      .where(eq(semanticVersions.workspaceId, ctx.workspaceId))
      .orderBy(desc(semanticVersions.versionNumber));

    return NextResponse.json({
      workspaceId: ctx.workspaceId,
      workspaceName: ctx.workspaceName,
      activeVersion:
        versions.find((v) => v.isActive) ?? versions[0] ?? null,
      versions,
    });
  } catch (err) {
    console.error("GET /api/schema error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load schema." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const user = await getSessionUser();
    assertAdminUser(user);

    const rawBody: unknown = await request.json();
    const parsed = PublishSchemaVersionBody.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid semantic schema definition.",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const created = await db.transaction(async (tx) => {
      const latest = await tx
        .select({ versionNumber: semanticVersions.versionNumber })
        .from(semanticVersions)
        .where(eq(semanticVersions.workspaceId, user.workspaceId))
        .orderBy(desc(semanticVersions.versionNumber))
        .limit(1);

      const nextVersionNumber = (latest[0]?.versionNumber ?? 0) + 1;

      await tx
        .update(semanticVersions)
        .set({ isActive: false })
        .where(eq(semanticVersions.workspaceId, user.workspaceId));

      const inserted = await tx
        .insert(semanticVersions)
        .values({
          workspaceId: user.workspaceId,
          versionNumber: nextVersionNumber,
          schemaJson: parsed.data.schemaJson,
          diffSummary: parsed.data.diffSummary.trim(),
          createdBy: user.id,
          isActive: true,
        })
        .returning({
          id: semanticVersions.id,
          versionNumber: semanticVersions.versionNumber,
          schemaJson: semanticVersions.schemaJson,
          diffSummary: semanticVersions.diffSummary,
          isActive: semanticVersions.isActive,
          createdAt: semanticVersions.createdAt,
        });

      return inserted[0]!;
    });

    return NextResponse.json({ version: created }, { status: 201 });
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("POST /api/schema error:", err);
    return NextResponse.json(
      { error: "Failed to publish semantic schema version." },
      { status: 500 }
    );
  }
}
