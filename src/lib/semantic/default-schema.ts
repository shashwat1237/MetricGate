import type { SemanticSchema } from "./types";

export const DEFAULT_SEMANTIC_SCHEMA: SemanticSchema = {
  models: {
    invoices: {
      name: "invoices",
      sqlTable: "warehouse.invoices",
      primaryKey: "id",
      idempotencyKey: "external_webhook_id",
      timestampCol: "updated_at",
      eventTimeCol: "issued_at",
      freshnessSlaHours: 24,
      dimensions: {
        status: {
          sqlCol: "status",
          type: "string",
          description: "Invoice payment status: paid, open, or void",
        },
        issued_at: {
          sqlCol: "issued_at",
          type: "date",
          description: "Timestamp when the invoice was issued",
        },
        updated_at: {
          sqlCol: "updated_at",
          type: "date",
          description: "Ingestion watermark timestamp",
        },
        customer_id: {
          sqlCol: "customer_id",
          type: "string",
          description: "Customer identifier",
        },
        subscription_id: {
          sqlCol: "subscription_id",
          type: "string",
          description: "Subscription identifier",
        },
      },
      measures: {
        gross_billed_usd: {
          agg: "sum",
          sqlCol: "amount_cents",
          filterSql: "status = 'paid'",
          unit: "usd",
          scaleDivisor: 100,
          description: "Total paid invoice revenue in USD",
        },
        paid_invoice_count: {
          agg: "count",
          sqlCol: "id",
          filterSql: "status = 'paid'",
          unit: "count",
          description: "Total count of paid invoices",
        },
      },
    },
    refunds: {
      name: "refunds",
      sqlTable: "warehouse.refunds",
      primaryKey: "id",
      idempotencyKey: "external_refund_id",
      timestampCol: "updated_at",
      eventTimeCol: "refunded_at",
      freshnessSlaHours: 24,
      dimensions: {
        reason: {
          sqlCol: "reason",
          type: "string",
          description: "Refund reason category",
        },
        refunded_at: {
          sqlCol: "refunded_at",
          type: "date",
          description: "Timestamp when the refund was processed",
        },
        updated_at: {
          sqlCol: "updated_at",
          type: "date",
          description: "Ingestion watermark timestamp",
        },
        customer_id: {
          sqlCol: "customer_id",
          type: "string",
          description: "Customer identifier",
        },
        invoice_id: {
          sqlCol: "invoice_id",
          type: "string",
          description: "Invoice identifier",
        },
      },
      measures: {
        total_refunds_usd: {
          agg: "sum",
          sqlCol: "amount_cents",
          unit: "usd",
          scaleDivisor: 100,
          description: "Total refunded revenue in USD",
        },
        refund_count: {
          agg: "count",
          sqlCol: "id",
          unit: "count",
          description: "Total count of refund transactions",
        },
      },
    },
    subscriptions: {
      name: "subscriptions",
      sqlTable: "warehouse.subscriptions",
      primaryKey: "id",
      timestampCol: "updated_at",
      eventTimeCol: "started_at",
      freshnessSlaHours: 24,
      dimensions: {
        plan_tier: {
          sqlCol: "plan_tier",
          type: "string",
          description: "Subscription plan tier: starter, growth, or enterprise",
        },
        status: {
          sqlCol: "status",
          type: "string",
          description: "Subscription status: active, canceled, or past_due",
        },
        started_at: {
          sqlCol: "started_at",
          type: "date",
          description: "Timestamp when subscription started",
        },
        customer_id: {
          sqlCol: "customer_id",
          type: "string",
          description: "Customer identifier",
        },
      },
      measures: {
        contracted_mrr_usd: {
          agg: "sum",
          sqlCol: "mrr_cents",
          filterSql: "status = 'active'",
          unit: "usd",
          scaleDivisor: 100,
          description: "Active contracted monthly recurring revenue in USD",
        },
        active_subscriptions: {
          agg: "count",
          sqlCol: "id",
          filterSql: "status = 'active'",
          unit: "count",
          description: "Count of active subscriptions",
        },
      },
    },
    customers: {
      name: "customers",
      sqlTable: "warehouse.customers",
      primaryKey: "id",
      timestampCol: "updated_at",
      eventTimeCol: "created_at",
      freshnessSlaHours: 24,
      dimensions: {
        company_name: {
          sqlCol: "company_name",
          type: "string",
          description: "Customer company name",
        },
        region: {
          sqlCol: "region",
          type: "string",
          description: "Geographic region: US, UK, EU, or APAC",
        },
        segment: {
          sqlCol: "segment",
          type: "string",
          description: "Market segment: SMB, Mid-Market, or Enterprise",
        },
        created_at: {
          sqlCol: "created_at",
          type: "date",
          description: "Customer account creation timestamp",
        },
      },
      measures: {
        customer_count: {
          agg: "count_distinct",
          sqlCol: "id",
          unit: "count",
          description: "Distinct count of customers",
        },
      },
    },
  },
  derivedMeasures: {
    net_mrr_usd: {
      expression: "gross_billed_usd - total_refunds_usd",
      dependsOn: ["invoices.gross_billed_usd", "refunds.total_refunds_usd"],
      unit: "usd",
      description: "Paid invoice revenue minus refunds (fan-out safe)",
    },
    refund_rate_pct: {
      expression:
        "CASE WHEN gross_billed_usd = 0 THEN 0 ELSE (total_refunds_usd / gross_billed_usd) * 100.0 END",
      dependsOn: ["invoices.gross_billed_usd", "refunds.total_refunds_usd"],
      unit: "percent",
      description: "Refunds as a percentage of gross billed revenue",
    },
  },
  joinGraph: [
    {
      fromModel: "invoices",
      toModel: "subscriptions",
      fromCol: "subscription_id",
      toCol: "id",
      cardinality: "many_to_one",
    },
    {
      fromModel: "invoices",
      toModel: "customers",
      fromCol: "customer_id",
      toCol: "id",
      cardinality: "many_to_one",
    },
    {
      fromModel: "refunds",
      toModel: "invoices",
      fromCol: "invoice_id",
      toCol: "id",
      cardinality: "many_to_one",
    },
    {
      fromModel: "refunds",
      toModel: "customers",
      fromCol: "customer_id",
      toCol: "id",
      cardinality: "many_to_one",
    },
    {
      fromModel: "subscriptions",
      toModel: "customers",
      fromCol: "customer_id",
      toCol: "id",
      cardinality: "many_to_one",
    },
  ],
};
