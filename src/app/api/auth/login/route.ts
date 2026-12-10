import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users, workspaces } from "@/db/schema";
import {
  attachSessionCookie,
  createSession,
  verifyPassword,
} from "@/lib/auth/session";

export const runtime = "nodejs";

const LoginBodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const rawBody: unknown = await request.json();
    const parsed = LoginBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid email or password format." },
        { status: 400 }
      );
    }

    const db = getDb();
    const emailNormalized = parsed.data.email.trim().toLowerCase();

    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
        role: users.role,
        workspaceId: users.workspaceId,
        workspaceName: workspaces.name,
      })
      .from(users)
      .innerJoin(workspaces, eq(users.workspaceId, workspaces.id))
      .where(eq(users.email, emailNormalized))
      .limit(1);

    const userRow = rows[0];
    if (!userRow) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const passwordOk = await verifyPassword(
      parsed.data.password,
      userRow.passwordHash
    );
    if (!passwordOk) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const { rawToken, expiresAt } = await createSession(userRow.id);
    const response = NextResponse.json({
      user: {
        id: userRow.id,
        email: userRow.email,
        role: userRow.role,
        workspaceId: userRow.workspaceId,
        workspaceName: userRow.workspaceName,
      },
    });
    attachSessionCookie(response, rawToken, expiresAt);
    return response;
  } catch (err) {
    console.error("Login error:", err);
    return NextResponse.json(
      { error: "Authentication service error." },
      { status: 500 }
    );
  }
}
