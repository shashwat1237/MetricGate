import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { getAppSql, getDb } from "./index";
import {
  semanticVersions,
  users,
  warehouseRawCustomers,
  warehouseRawInvoices,
  warehouseRawRefunds,
  warehouseRawSubscriptions,
  workspaces,
} from "./schema";
import { hashPassword } from "../lib/auth/session";
import { DEFAULT_SEMANTIC_SCHEMA } from "../lib/semantic/default-schema";

// Load .env.local or .env when executed via tsx CLI
function loadEnvFileIfPresent(): void {
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.resolve(process.cwd(), filename);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const content = fs.readFileSync(filePath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) {
        continue;
      }
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

// Deterministic Mulberry32 PRNG (no Math.random())
function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  const idx = Math.floor(rng() * arr.length);
  return arr[idx]!;
}

const REGIONS = ["US", "UK", "EU", "APAC"] as const;
const SEGMENTS = ["SMB", "Mid-Market", "Enterprise"] as const;
const PLAN_TIERS = ["starter", "growth", "enterprise"] as const;
const REFUND_REASONS = [
  "billing_adjustment",
  "duplicate_charge_credit",
  "seat_downgrade",
  "sla_credit",
] as const;

const MRR_BY_TIER: Record<"starter" | "growth" | "enterprise", number> = {
  starter: 9900,
  growth: 49900,
  enterprise: 249900,
};

const COMPANY_PREFIXES = [
  "Apex",
  "Northstar",
  "Vanguard",
  "Helios",
  "Kinetix",
  "Strata",
  "Cobalt",
  "Meridian",
  "Orbital",
  "Pulse",
  "Vertex",
  "Lumen",
  "Boreal",
  "Catalyst",
  "Vector",
];

const COMPANY_SUFFIXES = [
  "Cloud",
  "Systems",
  "Data",
  "Labs",
  "AI",
  "Analytics",
  "Works",
  "IO",
];

async function main(): Promise<void> {
  loadEnvFileIfPresent();
  const db = getDb();
  const sqlClient = getAppSql();
  const rng = createPrng(20261209);
  const now = new Date();

  console.log("Seeding MetricGate control plane and warehouse_raw tables...");

  // 1. Upsert Workspace
  const workspaceSlug = "the-data-family-demo";
  const existingWs = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.slug, workspaceSlug))
    .limit(1);

  let workspaceId: string;
  if (existingWs[0]) {
    workspaceId = existingWs[0].id;
  } else {
    const inserted = await db
      .insert(workspaces)
      .values({
        name: "The Data Family Demo",
        slug: workspaceSlug,
      })
      .returning({ id: workspaces.id });
    workspaceId = inserted[0]!.id;
  }

  // 2. Upsert Admin & Analyst Users
  const adminEmail = "admin@metricgate.dev";
  const analystEmail = "analyst@metricgate.dev";
  const adminHash = await hashPassword("AdminPass123!");
  const analystHash = await hashPassword("AnalystPass123!");

  for (const userSpec of [
    { email: adminEmail, passwordHash: adminHash, role: "admin" as const },
    { email: analystEmail, passwordHash: analystHash, role: "analyst" as const },
  ]) {
    const existingUser = await db
      .select()
      .from(users)
      .where(eq(users.email, userSpec.email))
      .limit(1);

    if (existingUser[0]) {
      await db
        .update(users)
        .set({
          passwordHash: userSpec.passwordHash,
          role: userSpec.role,
          workspaceId,
        })
        .where(eq(users.id, existingUser[0].id));
    } else {
      await db.insert(users).values({
        workspaceId,
        email: userSpec.email,
        passwordHash: userSpec.passwordHash,
        role: userSpec.role,
      });
    }
  }

  const adminRow = (
    await db.select().from(users).where(eq(users.email, adminEmail)).limit(1)
  )[0]!;

  // 3. Ensure active semantic schema v1 exists
  const existingV1 = await db
    .select()
    .from(semanticVersions)
    .where(
      and(
        eq(semanticVersions.workspaceId, workspaceId),
        eq(semanticVersions.versionNumber, 1)
      )
    )
    .limit(1);

  if (!existingV1[0]) {
    const anyExisting = await db
      .select()
      .from(semanticVersions)
      .where(eq(semanticVersions.workspaceId, workspaceId))
      .limit(1);

    await db.insert(semanticVersions).values({
      workspaceId,
      versionNumber: 1,
      schemaJson: DEFAULT_SEMANTIC_SCHEMA,
      diffSummary: "Initial governed SaaS semantic model (v1)",
      createdBy: adminRow.id,
      isActive: anyExisting.length === 0,
    });
  }

  // 4. Deterministically re-seed warehouse_raw tables relative to NOW()
  const staleUpdatedAt = new Date(now.getTime() - 52 * 60 * 60 * 1000);
  const freshUpdatedAt = new Date(now.getTime() - 45 * 60 * 1000);
  const dupUpdatedAt = new Date(now.getTime() - 60 * 60 * 1000);

  // 120 customers
  const customersData: Array<typeof warehouseRawCustomers.$inferInsert> = [];
  for (let i = 1; i <= 120; i++) {
    const region = REGIONS[(i - 1) % REGIONS.length]!;
    const segment =
      i <= 36 ? "Enterprise" : i <= 78 ? "Mid-Market" : "SMB";
    const monthsBack = 6 + Math.floor(rng() * 6);
    const createdAt = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1 + (i % 25))
    );
    const updatedAt = i % 5 === 0 ? freshUpdatedAt : staleUpdatedAt;
    const prefix = COMPANY_PREFIXES[(i - 1) % COMPANY_PREFIXES.length]!;
    const suffix = COMPANY_SUFFIXES[Math.floor((i - 1) / COMPANY_PREFIXES.length) % COMPANY_SUFFIXES.length]!;

    customersData.push({
      id: `cust_${String(i).padStart(3, "0")}`,
      companyName: `${prefix} ${suffix} #${i}`,
      region,
      segment,
      createdAt,
      updatedAt,
    });
  }

  // 150 subscriptions (first 120 map 1:1 to customers; extra 30 give customers multi-sub fan-out)
  const subscriptionsData: Array<typeof warehouseRawSubscriptions.$inferInsert> = [];
  for (let i = 1; i <= 150; i++) {
    const custIdx = i <= 120 ? i : ((i - 121) * 3) + 1;
    const customer = customersData[custIdx - 1]!;
    let planTier: "starter" | "growth" | "enterprise";
    if (customer.segment === "Enterprise") {
      planTier = i % 4 === 0 ? "growth" : "enterprise";
    } else if (customer.segment === "Mid-Market") {
      planTier = i % 5 === 0 ? "enterprise" : "growth";
    } else {
      planTier = i % 6 === 0 ? "growth" : "starter";
    }
    const status: "active" | "canceled" | "past_due" =
      i % 15 === 0 ? "canceled" : i % 25 === 0 ? "past_due" : "active";

    // Spread subscription start dates across last 7 months so every month has active subs
    const monthsAgo = (i % 7) + 1;
    const startedAt = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1 + (i % 24), 10, 0, 0)
    );
    const endedAt =
      status === "canceled"
        ? new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 0, 0, 0)
          )
        : null;
    const updatedAt = i % 6 === 0 ? freshUpdatedAt : staleUpdatedAt;

    subscriptionsData.push({
      id: `sub_${String(i).padStart(3, "0")}`,
      customerId: customer.id,
      planTier,
      status,
      mrrCents: MRR_BY_TIER[planTier],
      startedAt,
      endedAt,
      updatedAt,
    });
  }

  // Invoices & Refunds across last 6 full calendar months + partial current month
  const invoicesData: Array<typeof warehouseRawInvoices.$inferInsert> = [];
  const refundsData: Array<typeof warehouseRawRefunds.$inferInsert> = [];

  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth();
  const partialMaxDay = Math.min(now.getUTCDate(), 9);

  let invSeq = 1;
  let refSeq = 1;

  // Base invoices for monthOffsets -6 .. 0 (0 = current partial month)
  for (let monthOffset = -6; monthOffset <= 0; monthOffset++) {
    const targetMonthDate = new Date(Date.UTC(curYear, curMonth + monthOffset, 1));
    const y = targetMonthDate.getUTCFullYear();
    const m = targetMonthDate.getUTCMonth();
    const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const maxDayForMonth = monthOffset === 0 ? partialMaxDay : Math.min(daysInMonth, 28);

    for (let sIdx = 0; sIdx < subscriptionsData.length; sIdx++) {
      const sub = subscriptionsData[sIdx]!;
      if (sub.status === "canceled" && monthOffset >= -1) {
        continue;
      }

      const day = 1 + (sIdx % maxDayForMonth);
      const issuedAt = new Date(Date.UTC(y, m, day, 12, (sIdx * 7) % 60, 0));

      // In partial current month, skip a small fraction to mimic gradual billing cycle
      if (monthOffset === 0 && day > partialMaxDay) {
        continue;
      }

      const status: "paid" | "open" | "void" =
        invSeq % 37 === 0 ? "open" : invSeq % 53 === 0 ? "void" : "paid";
      const invId = `inv_${String(invSeq).padStart(5, "0")}`;
      const webhookId = `wh_evt_${String(invSeq).padStart(6, "0")}`;

      // Recent rows (last 7 days or partial current month) get freshUpdatedAt; older get staleUpdatedAt
      const ageHours = (now.getTime() - issuedAt.getTime()) / (1000 * 60 * 60);
      const updatedAt =
        ageHours <= 168 || (monthOffset === -1 && sIdx % 10 === 0)
          ? freshUpdatedAt
          : staleUpdatedAt;

      invoicesData.push({
        id: invId,
        externalWebhookId: webhookId,
        subscriptionId: sub.id,
        customerId: sub.customerId,
        amountCents: sub.mrrCents,
        status,
        issuedAt,
        updatedAt,
        scenarioTag: "base",
      });

      // ~12% of base paid invoices get a modest partial refund
      if (status === "paid" && invSeq % 8 === 0) {
        const refundCents = Math.round(sub.mrrCents * (0.1 + rng() * 0.15));
        const refundedAt = new Date(
          Math.min(
            issuedAt.getTime() + 2 * 24 * 60 * 60 * 1000,
            Date.UTC(y, m, maxDayForMonth, 18, 0, 0)
          )
        );
        refundsData.push({
          id: `ref_${String(refSeq).padStart(5, "0")}`,
          externalRefundId: `re_evt_${String(refSeq).padStart(6, "0")}`,
          invoiceId: invId,
          customerId: sub.customerId,
          amountCents: refundCents,
          reason: pick(rng, REFUND_REASONS),
          refundedAt,
          updatedAt,
          scenarioTag: "base",
        });
        refSeq++;
      }

      invSeq++;
    }
  }

  // Chasm-Trap amplification rows (`scenario_tag = 'chasm_extra'`)
  // 25 Enterprise & Growth subscriptions across last 3 months: 2 add-on invoices/month + 3 partial refunds/invoice
  const chasmSubs = subscriptionsData
    .filter(
      (s) =>
        s.status === "active" &&
        (s.planTier === "enterprise" || s.planTier === "growth")
    )
    .slice(0, 25);

  const chasmMonthOffsets = [-2, -1, 0];
  for (const monthOffset of chasmMonthOffsets) {
    const targetMonthDate = new Date(Date.UTC(curYear, curMonth + monthOffset, 1));
    const y = targetMonthDate.getUTCFullYear();
    const m = targetMonthDate.getUTCMonth();
    const maxDayForMonth = monthOffset === 0 ? partialMaxDay : 24;

    for (let cIdx = 0; cIdx < chasmSubs.length; cIdx++) {
      const sub = chasmSubs[cIdx]!;
      for (let addon = 1; addon <= 2; addon++) {
        const day = 1 + ((cIdx + addon * 3) % maxDayForMonth);
        const issuedAt = new Date(Date.UTC(y, m, day, 14, addon * 15, 0));
        const addonAmount = sub.planTier === "enterprise" ? 120000 : 35000;
        const invId = `inv_chasm_${String(invSeq).padStart(5, "0")}`;

        invoicesData.push({
          id: invId,
          externalWebhookId: `wh_chasm_${String(invSeq).padStart(6, "0")}`,
          subscriptionId: sub.id,
          customerId: sub.customerId,
          amountCents: addonAmount,
          status: "paid",
          issuedAt,
          updatedAt: monthOffset === 0 ? freshUpdatedAt : staleUpdatedAt,
          scenarioTag: "chasm_extra",
        });

        for (let r = 1; r <= 3; r++) {
          const refDay = Math.min(maxDayForMonth, day + r);
          const refundedAt = new Date(Date.UTC(y, m, refDay, 16, r * 10, 0));
          refundsData.push({
            id: `ref_chasm_${String(refSeq).padStart(5, "0")}`,
            externalRefundId: `re_chasm_${String(refSeq).padStart(6, "0")}`,
            invoiceId: invId,
            customerId: sub.customerId,
            amountCents: Math.round(addonAmount * 0.08),
            reason: REFUND_REASONS[r % REFUND_REASONS.length]!,
            refundedAt,
            updatedAt: monthOffset === 0 ? freshUpdatedAt : staleUpdatedAt,
            scenarioTag: "chasm_extra",
          });
          refSeq++;
        }
        invSeq++;
      }
    }
  }

  // Duplicate Webhook rows (`scenario_tag = 'dup_webhook'`)
  // Duplicate 100% of paid base invoices from the last 7 days of seeded data
  const basePaidInvoices = invoicesData.filter(
    (inv) => inv.scenarioTag === "base" && inv.status === "paid"
  );
  const maxSeededTime = basePaidInvoices.reduce(
    (max, inv) => Math.max(max, new Date(inv.issuedAt).getTime()),
    0
  );
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const dupCutoff = Math.min(
    now.getTime() - sevenDaysMs,
    maxSeededTime - sevenDaysMs
  );

  const dupInvoices: Array<typeof warehouseRawInvoices.$inferInsert> = [];
  for (const inv of basePaidInvoices) {
    if (new Date(inv.issuedAt).getTime() >= dupCutoff) {
      dupInvoices.push({
        id: `inv_dup_${inv.id}`,
        externalWebhookId: inv.externalWebhookId, // IDENTICAL idempotency key!
        subscriptionId: inv.subscriptionId,
        customerId: inv.customerId,
        amountCents: inv.amountCents,
        status: inv.status,
        issuedAt: inv.issuedAt,
        updatedAt: dupUpdatedAt,
        scenarioTag: "dup_webhook",
      });
    }
  }

  const allInvoices = [...invoicesData, ...dupInvoices];

  // Clear and insert warehouse_raw tables in transaction
  await db.transaction(async (tx) => {
    await tx.delete(warehouseRawRefunds);
    await tx.delete(warehouseRawInvoices);
    await tx.delete(warehouseRawSubscriptions);
    await tx.delete(warehouseRawCustomers);

    await tx.insert(warehouseRawCustomers).values(customersData);
    await tx.insert(warehouseRawSubscriptions).values(subscriptionsData);

    // Batch insert invoices & refunds to stay well under Postgres param limit
    const BATCH_SIZE = 250;
    for (let i = 0; i < allInvoices.length; i += BATCH_SIZE) {
      await tx
        .insert(warehouseRawInvoices)
        .values(allInvoices.slice(i, i + BATCH_SIZE));
    }
    for (let i = 0; i < refundsData.length; i += BATCH_SIZE) {
      await tx
        .insert(warehouseRawRefunds)
        .values(refundsData.slice(i, i + BATCH_SIZE));
    }
  });

  console.log(
    `Seeded successfully: 1 workspace, 2 users, ${customersData.length} customers, ${subscriptionsData.length} subscriptions, ${allInvoices.length} invoices (${dupInvoices.length} dup_webhook), ${refundsData.length} refunds.`
  );
  await sqlClient.end();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
