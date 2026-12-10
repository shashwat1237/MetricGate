import { describe, expect, it } from "vitest";
import {
  generateApiKeyMaterial,
  hashApiKey,
  isValidActiveApiKeyRecord,
} from "@/lib/auth/api-keys";
import {
  ForbiddenError,
  UnauthorizedError,
  assertAdminUser,
  canManageApiKeys,
  canMutateSemanticSchema,
} from "@/lib/auth/session";

describe("API Key Security & RBAC", () => {
  it("generates mg_live_ API keys with deterministic SHA-256 hashes and prefix", () => {
    const keyMaterial = generateApiKeyMaterial();
    expect(keyMaterial.rawKey.startsWith("mg_live_")).toBe(true);
    expect(keyMaterial.keyPrefix).toBe(keyMaterial.rawKey.slice(0, 12));
    expect(keyMaterial.keyHash).toBe(hashApiKey(keyMaterial.rawKey));
    expect(keyMaterial.keyHash).toHaveLength(64);
  });

  it("validates active API keys and rejects revoked or tampered keys", () => {
    const material = generateApiKeyMaterial();

    expect(
      isValidActiveApiKeyRecord(
        { keyHash: material.keyHash, revokedAt: null },
        material.rawKey
      )
    ).toBe(true);

    expect(
      isValidActiveApiKeyRecord(
        { keyHash: material.keyHash, revokedAt: new Date("2026-12-01T00:00:00Z") },
        material.rawKey
      )
    ).toBe(false);

    expect(
      isValidActiveApiKeyRecord(
        { keyHash: material.keyHash, revokedAt: null },
        "mg_live_00000000000000000000000000000000"
      )
    ).toBe(false);
  });

  it("enforces server-side RBAC denying analysts from schema mutation and API key management", () => {
    expect(canMutateSemanticSchema("admin")).toBe(true);
    expect(canManageApiKeys("admin")).toBe(true);

    expect(canMutateSemanticSchema("analyst")).toBe(false);
    expect(canManageApiKeys("analyst")).toBe(false);
    expect(canMutateSemanticSchema(null)).toBe(false);

    expect(() => assertAdminUser(null)).toThrow(UnauthorizedError);
    expect(() =>
      assertAdminUser({
        id: "u1",
        email: "analyst@metricgate.dev",
        role: "analyst",
        workspaceId: "w1",
        workspaceName: "Demo",
      })
    ).toThrow(ForbiddenError);

    expect(() =>
      assertAdminUser({
        id: "u2",
        email: "admin@metricgate.dev",
        role: "admin",
        workspaceId: "w1",
        workspaceName: "Demo",
      })
    ).not.toThrow();
  });
});
