import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { getDb } from "@/db";
import { sessions, users, workspaces } from "@/db/schema";

export const SESSION_COOKIE_NAME = "mg_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type UserRole = "admin" | "analyst";

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  workspaceId: string;
  workspaceName: string;
}

export class UnauthorizedError extends Error {
  constructor(message = "Authentication required.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "Forbidden: admin role required.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function hashSessionToken(rawToken: string): string {
  const secret = process.env.SESSION_SECRET?.trim() ?? "";
  if (secret.length > 0) {
    return crypto.createHmac("sha256", secret).update(rawToken).digest("hex");
  }
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function canMutateSemanticSchema(role: UserRole | null | undefined): boolean {
  return role === "admin";
}

export function canManageApiKeys(role: UserRole | null | undefined): boolean {
  return role === "admin";
}

export function assertAdminUser<T extends { role: UserRole }>(
  user: T | null | undefined
): asserts user is T & { role: "admin" } {
  if (!user) {
    throw new UnauthorizedError();
  }
  if (user.role !== "admin") {
    throw new ForbiddenError("Only workspace admins can perform this action.");
  }
}

export async function createSession(userId: string): Promise<{
  rawToken: string;
  expiresAt: Date;
}> {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt,
  });

  return { rawToken, expiresAt };
}

export async function deleteSessionByToken(rawToken: string): Promise<void> {
  const db = getDb();
  const tokenHash = hashSessionToken(rawToken);
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

export async function getSessionUserFromToken(
  rawToken: string | undefined
): Promise<AuthenticatedUser | null> {
  if (!rawToken) {
    return null;
  }
  const db = getDb();
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      workspaceId: users.workspaceId,
      workspaceName: workspaces.name,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .innerJoin(workspaces, eq(users.workspaceId, workspaces.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }
  return row;
}

export async function getSessionUser(): Promise<AuthenticatedUser | null> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return getSessionUserFromToken(rawToken);
}

export function attachSessionCookie(
  response: NextResponse,
  rawToken: string,
  expiresAt: Date
): void {
  response.cookies.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
