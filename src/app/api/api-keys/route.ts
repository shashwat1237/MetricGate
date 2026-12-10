import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { apiKeys } from "@/db/schema";
import { generateApiKeyMaterial } from "@/lib/auth/api-keys";
import {
  ForbiddenError,
  UnauthorizedError,
  assertAdminUser,
  getSessionUser,
} from "@/lib/auth/session";

export const runtime = "nodejs";

const CreateApiKeySchema = z.object({
  name: z.string().min(2).max(80),
  rateLimitPerMin: z.number().int().min(1).max(600).default(20),
});

const DeleteApiKeySchema = z.object({
  id: z.string().uuid(),
});

export async function GET(): Promise<NextResponse> {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      );
    }

    const db = getDb();
    const keys = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        role: apiKeys.role,
        rateLimitPerMin: apiKeys.rateLimitPerMin,
        lastUsedAt: apiKeys.lastUsedAt,
        revokedAt: apiKeys.revokedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, user.workspaceId))
      .orderBy(desc(apiKeys.createdAt));

    return NextResponse.json({ keys, role: user.role });
  } catch (err) {
    console.error("GET /api/api-keys error:", err);
    return NextResponse.json(
      { error: "Failed to load API keys." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const user = await getSessionUser();
    assertAdminUser(user);

    const rawBody: unknown = await request.json();
    const parsed = CreateApiKeySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid API key request.", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const material = generateApiKeyMaterial();
    const db = getDb();
    const inserted = await db
      .insert(apiKeys)
      .values({
        workspaceId: user.workspaceId,
        name: parsed.data.name.trim(),
        keyPrefix: material.keyPrefix,
        keyHash: material.keyHash,
        role: "analyst",
        rateLimitPerMin: parsed.data.rateLimitPerMin,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        role: apiKeys.role,
        rateLimitPerMin: apiKeys.rateLimitPerMin,
        lastUsedAt: apiKeys.lastUsedAt,
        revokedAt: apiKeys.revokedAt,
        createdAt: apiKeys.createdAt,
      });

    return NextResponse.json(
      {
        apiKey: inserted[0]!,
        rawKey: material.rawKey,
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("POST /api/api-keys error:", err);
    return NextResponse.json(
      { error: "Failed to create API key." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  try {
    const user = await getSessionUser();
    assertAdminUser(user);

    const url = new URL(request.url);
    let keyId = url.searchParams.get("id");
    if (!keyId) {
      const rawBody: unknown = await request.json().catch(() => null);
      const parsed = DeleteApiKeySchema.safeParse(rawBody);
      if (parsed.success) {
        keyId = parsed.data.id;
      }
    } else {
      const parsedId = z.string().uuid().safeParse(keyId);
      if (!parsedId.success) {
        keyId = null;
      }
    }

    if (!keyId) {
      return NextResponse.json(
        { error: "Valid API key id (UUID) is required." },
        { status: 400 }
      );
    }

    const db = getDb();
    const updated = await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiKeys.id, keyId), eq(apiKeys.workspaceId, user.workspaceId))
      )
      .returning({ id: apiKeys.id, revokedAt: apiKeys.revokedAt });

    if (updated.length === 0) {
      return NextResponse.json({ error: "API key not found." }, { status: 404 });
    }

    return NextResponse.json({ revoked: updated[0]! });
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("DELETE /api/api-keys error:", err);
    return NextResponse.json(
      { error: "Failed to revoke API key." },
      { status: 500 }
    );
  }
}
