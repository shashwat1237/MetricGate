-- MetricGate Warehouse Views & Read-Only Role Setup
-- Run this in Supabase SQL Editor AFTER running `npm run db:push` (so warehouse_raw.* tables exist)
-- or run the schema creation first and then re-run after db:push.

CREATE SCHEMA IF NOT EXISTS warehouse;
CREATE SCHEMA IF NOT EXISTS warehouse_raw;

CREATE OR REPLACE VIEW warehouse.customers AS
SELECT id, company_name, region, segment, created_at, updated_at
FROM warehouse_raw.customers
WHERE COALESCE(current_setting('app.sabotage_stale', true), 'off') <> 'on'
   OR updated_at <= NOW() - INTERVAL '48 hours';

CREATE OR REPLACE VIEW warehouse.subscriptions AS
SELECT id, customer_id, plan_tier, status, mrr_cents, started_at, ended_at, updated_at
FROM warehouse_raw.subscriptions
WHERE COALESCE(current_setting('app.sabotage_stale', true), 'off') <> 'on'
   OR updated_at <= NOW() - INTERVAL '48 hours';

CREATE OR REPLACE VIEW warehouse.invoices AS
SELECT id, external_webhook_id, subscription_id, customer_id, amount_cents, status, issued_at, updated_at
FROM warehouse_raw.invoices
WHERE (
    scenario_tag = 'base'
    OR (scenario_tag = 'chasm_extra' AND COALESCE(current_setting('app.sabotage_chasm', true), 'off') = 'on')
    OR (scenario_tag = 'dup_webhook' AND COALESCE(current_setting('app.sabotage_dup', true), 'off') = 'on')
)
AND (
    COALESCE(current_setting('app.sabotage_stale', true), 'off') <> 'on'
    OR updated_at <= NOW() - INTERVAL '48 hours'
);

CREATE OR REPLACE VIEW warehouse.refunds AS
SELECT id, external_refund_id, invoice_id, customer_id, amount_cents, reason, refunded_at, updated_at
FROM warehouse_raw.refunds
WHERE (
    scenario_tag = 'base'
    OR (scenario_tag = 'chasm_extra' AND COALESCE(current_setting('app.sabotage_chasm', true), 'off') = 'on')
)
AND (
    COALESCE(current_setting('app.sabotage_stale', true), 'off') <> 'on'
    OR updated_at <= NOW() - INTERVAL '48 hours'
);

-- ============================================================================
-- Optional: Dedicated Read-Only Warehouse Role (Recommended for Production)
-- Replace 'CHANGE_ME_STRONG_PASSWORD' and set WAREHOUSE_READONLY_DATABASE_URL
-- ============================================================================
-- DO $$
-- BEGIN
--   IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'metricgate_ro') THEN
--     CREATE ROLE metricgate_ro WITH LOGIN PASSWORD 'CHANGE_ME_STRONG_PASSWORD';
--   END IF;
-- END
-- $$;
--
-- REVOKE ALL ON SCHEMA public FROM metricgate_ro;
-- REVOKE ALL ON SCHEMA warehouse_raw FROM metricgate_ro;
-- REVOKE ALL ON ALL TABLES IN SCHEMA public FROM metricgate_ro;
-- REVOKE ALL ON ALL TABLES IN SCHEMA warehouse_raw FROM metricgate_ro;
--
-- GRANT USAGE ON SCHEMA warehouse TO metricgate_ro;
-- GRANT SELECT ON ALL TABLES IN SCHEMA warehouse TO metricgate_ro;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA warehouse GRANT SELECT ON TABLES TO metricgate_ro;
