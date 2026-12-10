import {
  pgTable,
  pgSchema,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  primaryKey,
} from "drizzle-orm/pg-core";
import type {
  SemanticSchema,
  SemanticQueryPlan,
  SabotageFlags,
} from "@/lib/semantic/types";
import type { VerificationCheckResult, Verdict } from "@/lib/verifier/types";

// ============================================================================
// Control Plane Tables (public schema)
// ============================================================================

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").$type<"admin" | "analyst">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const sessions = pgTable("sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const apiKeys = pgTable("api_keys", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  role: text("role").$type<"analyst">().notNull().default("analyst"),
  rateLimitPerMin: integer("rate_limit_per_min").notNull().default(20),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const semanticVersions = pgTable("semantic_versions", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  schemaJson: jsonb("schema_json").$type<SemanticSchema>().notNull(),
  diffSummary: text("diff_summary").notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  isActive: boolean("is_active").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  actorType: text("actor_type").$type<"demo" | "user" | "api_key">().notNull(),
  actorId: text("actor_id").notNull(),
  question: text("question").notNull(),
  semanticVersionId: uuid("semantic_version_id")
    .notNull()
    .references(() => semanticVersions.id, { onDelete: "restrict" }),
  semanticPlanJson: jsonb("semantic_plan_json").$type<SemanticQueryPlan | null>(),
  compiledSql: text("compiled_sql"),
  naiveSql: text("naive_sql"),
  sabotageFlagsJson: jsonb("sabotage_flags_json").$type<SabotageFlags>().notNull(),
  checksJson: jsonb("checks_json").$type<VerificationCheckResult[]>().notNull(),
  verdict: text("verdict").$type<Verdict>().notNull(),
  caveat: text("caveat").notNull(),
  executionMs: integer("execution_ms").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    keyHash: text("key_hash").notNull(),
    windowMinute: text("window_minute").notNull(),
    requestCount: integer("request_count").notNull().default(1),
  },
  (table) => [primaryKey({ columns: [table.keyHash, table.windowMinute] })]
);

// ============================================================================
// Warehouse Raw Schema (warehouse_raw)
// ============================================================================

export const warehouseRawSchema = pgSchema("warehouse_raw");

export const warehouseRawCustomers = warehouseRawSchema.table("customers", {
  id: text("id").primaryKey(),
  companyName: text("company_name").notNull(),
  region: text("region").$type<"US" | "UK" | "EU" | "APAC">().notNull(),
  segment: text("segment").$type<"SMB" | "Mid-Market" | "Enterprise">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export const warehouseRawSubscriptions = warehouseRawSchema.table("subscriptions", {
  id: text("id").primaryKey(),
  customerId: text("customer_id")
    .notNull()
    .references(() => warehouseRawCustomers.id, { onDelete: "cascade" }),
  planTier: text("plan_tier").$type<"starter" | "growth" | "enterprise">().notNull(),
  status: text("status").$type<"active" | "canceled" | "past_due">().notNull(),
  mrrCents: integer("mrr_cents").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export const warehouseRawInvoices = warehouseRawSchema.table("invoices", {
  id: text("id").primaryKey(),
  externalWebhookId: text("external_webhook_id").notNull(),
  subscriptionId: text("subscription_id")
    .notNull()
    .references(() => warehouseRawSubscriptions.id, { onDelete: "cascade" }),
  customerId: text("customer_id")
    .notNull()
    .references(() => warehouseRawCustomers.id, { onDelete: "cascade" }),
  amountCents: integer("amount_cents").notNull(),
  status: text("status").$type<"paid" | "open" | "void">().notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  scenarioTag: text("scenario_tag")
    .$type<"base" | "chasm_extra" | "dup_webhook">()
    .notNull(),
});

export const warehouseRawRefunds = warehouseRawSchema.table("refunds", {
  id: text("id").primaryKey(),
  externalRefundId: text("external_refund_id").notNull(),
  invoiceId: text("invoice_id")
    .notNull()
    .references(() => warehouseRawInvoices.id, { onDelete: "cascade" }),
  customerId: text("customer_id")
    .notNull()
    .references(() => warehouseRawCustomers.id, { onDelete: "cascade" }),
  amountCents: integer("amount_cents").notNull(),
  reason: text("reason").notNull(),
  refundedAt: timestamp("refunded_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  scenarioTag: text("scenario_tag").$type<"base" | "chasm_extra">().notNull(),
});
