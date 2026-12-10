import crypto from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { apiKeys, rateLimitBuckets } from "@/db/schema";

export interface GeneratedApiKey {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
}

export interface ApiKeyIdentity {
  id: string;
  workspaceId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  role: "analyst";
  rateLimitPerMin: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

export function generateApiKeyMaterial(): GeneratedApiKey {
  const secretPart = crypto.randomBytes(16).toString("hex");
  const rawKey = `mg_live_${secretPart}`;
  const keyPrefix = rawKey.slice(0, 12);
  const keyHash = hashApiKey(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

export function isValidActiveApiKeyRecord(
  record: { keyHash: string; revokedAt: Date | null },
  candidateRawKey: string
): boolean {
  if (record.revokedAt !== null) {
    return false;
  }
  if (!candidateRawKey.startsWith("mg_live_")) {
    return false;
  }
  const candidateHash = hashApiKey(candidateRawKey);
  const a = Buffer.from(record.keyHash, "hex");
  const b = Buffer.from(candidateHash, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() ?? null;
}

export async function authenticateApiKey(
  authHeader: string | null
): Promise<ApiKeyIdentity | null> {
  const rawKey = extractBearerToken(authHeader);
  if (!rawKey || !rawKey.startsWith("mg_live_")) {
    return null;
  }

  const db = getDb();
  const keyHash = hashApiKey(rawKey);
  const rows = await db
    .select({
      id: apiKeys.id,
      workspaceId: apiKeys.workspaceId,
      name: apiKeys.name,
      keyPrefix: apiKeys.keyPrefix,
      keyHash: apiKeys.keyHash,
      role: apiKeys.role,
      rateLimitPerMin: apiKeys.rateLimitPerMin,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .limit(1);

  const row = rows[0];
  if (!row || !isValidActiveApiKeyRecord(row, rawKey)) {
    return null;
  }

  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, row.id));

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    keyPrefix: row.keyPrefix,
    keyHash: row.keyHash,
    role: row.role,
    rateLimitPerMin: row.rateLimitPerMin,
  };
}

export async function enforcePostgresRateLimit(
  keyHash: string,
  limitPerMin: number,
  now: Date = new Date()
): Promise<RateLimitResult> {
  const db = getDb();
  const windowMinute = now.toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM

  const rows = await db
    .insert(rateLimitBuckets)
    .values({
      keyHash,
      windowMinute,
      requestCount: 1,
    })
    .onConflictDoUpdate({
      target: [rateLimitBuckets.keyHash, rateLimitBuckets.windowMinute],
      set: {
        requestCount: sql`${rateLimitBuckets.requestCount} + 1`,
      },
    })
    .returning({ requestCount: rateLimitBuckets.requestCount });

  const currentCount = rows[0]?.requestCount ?? 1;
  const remaining = Math.max(0, limitPerMin - currentCount);
  const secondsIntoMinute = now.getUTCSeconds();
  const retryAfterSeconds = Math.max(1, 60 - secondsIntoMinute);

  return {
    allowed: currentCount <= limitPerMin,
    limit: limitPerMin,
    remaining,
    retryAfterSeconds,
  };
}
