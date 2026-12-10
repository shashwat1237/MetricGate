import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { semanticVersions, workspaces } from "@/db/schema";
import { DEFAULT_SEMANTIC_SCHEMA } from "./default-schema";
import type { SemanticSchema } from "./types";

export interface ActiveWorkspaceSemanticContext {
  workspaceId: string;
  workspaceName: string;
  semanticVersionId: string;
  versionNumber: number;
  schema: SemanticSchema;
}

export async function getActiveSemanticContext(
  workspaceId?: string
): Promise<ActiveWorkspaceSemanticContext> {
  const db = getDb();

  const workspaceRows = workspaceId
    ? await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1)
    : await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.slug, "the-data-family-demo"))
        .limit(1);

  const workspace =
    workspaceRows[0] ?? (await db.select().from(workspaces).limit(1))[0];

  if (!workspace) {
    throw new Error(
      "No workspace found in database. Run `npm run db:seed` to initialize MetricGate."
    );
  }

  const versionRows = await db
    .select()
    .from(semanticVersions)
    .where(
      and(
        eq(semanticVersions.workspaceId, workspace.id),
        eq(semanticVersions.isActive, true)
      )
    )
    .orderBy(desc(semanticVersions.versionNumber))
    .limit(1);

  const activeVersion = versionRows[0];
  if (!activeVersion) {
    throw new Error(
      "No active semantic schema version found. Run `npm run db:seed` to initialize v1."
    );
  }

  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    semanticVersionId: activeVersion.id,
    versionNumber: activeVersion.versionNumber,
    schema: activeVersion.schemaJson ?? DEFAULT_SEMANTIC_SCHEMA,
  };
}
