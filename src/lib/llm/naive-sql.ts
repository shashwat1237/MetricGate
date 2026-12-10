import { z } from "zod";
import { assertSafeReadOnlySql } from "@/lib/semantic/ast-guard";
import { generateStructuredJson } from "./groq";

const NaiveSqlOutputSchema = z.object({
  sql: z.string().min(10),
});

const RAW_WAREHOUSE_DDL = `
CREATE VIEW warehouse.customers (
  id TEXT,
  company_name TEXT,
  region TEXT, -- 'US' | 'UK' | 'EU' | 'APAC'
  segment TEXT, -- 'SMB' | 'Mid-Market' | 'Enterprise'
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE VIEW warehouse.subscriptions (
  id TEXT,
  customer_id TEXT, -- FK -> customers.id
  plan_tier TEXT, -- 'starter' | 'growth' | 'enterprise'
  status TEXT, -- 'active' | 'canceled' | 'past_due'
  mrr_cents INTEGER,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE VIEW warehouse.invoices (
  id TEXT,
  external_webhook_id TEXT,
  subscription_id TEXT, -- FK -> subscriptions.id
  customer_id TEXT, -- FK -> customers.id
  amount_cents INTEGER,
  status TEXT, -- 'paid' | 'open' | 'void'
  issued_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE VIEW warehouse.refunds (
  id TEXT,
  external_refund_id TEXT,
  invoice_id TEXT, -- FK -> invoices.id
  customer_id TEXT, -- FK -> customers.id
  amount_cents INTEGER,
  reason TEXT,
  refunded_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);
`.trim();

export async function generateNaiveSql(
  question: string,
  now: Date = new Date()
): Promise<string> {
  const todayIso = now.toISOString().slice(0, 10);

  const systemPrompt = `You are a standard Text-to-SQL assistant.
Write a single PostgreSQL SELECT query to answer the user's question using ONLY the views below.
Today's UTC date is ${todayIso}.

${RAW_WAREHOUSE_DDL}

Guidelines:
- Return JSON: { "sql": "..." }
- Use standard JOINs directly between the warehouse.* views needed to answer the question.
- Convert cents to USD by dividing by 100.0.
- For paid invoice revenue, filter invoices.status = 'paid'.
- For active contracted MRR, filter subscriptions.status = 'active'.
- Use explicit schema-qualified table names (warehouse.customers, warehouse.subscriptions, warehouse.invoices, warehouse.refunds).
- Output a single SELECT query with no semicolon at the end and no DDL/DML.`;

  let result = await generateStructuredJson({
    systemPrompt,
    userPrompt: `Question: ${question}`,
    schema: NaiveSqlOutputSchema,
    temperature: 0,
  });

  try {
    assertSafeReadOnlySql(result.sql);
    return result.sql;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    result = await generateStructuredJson({
      systemPrompt,
      userPrompt: `Question: ${question}\n\nYour previous SQL failed safety validation: ${errMsg}. Return a valid single PostgreSQL SELECT query referencing only warehouse.customers, warehouse.subscriptions, warehouse.invoices, warehouse.refunds.`,
      schema: NaiveSqlOutputSchema,
      temperature: 0,
    });
    assertSafeReadOnlySql(result.sql);
    return result.sql;
  }
}
