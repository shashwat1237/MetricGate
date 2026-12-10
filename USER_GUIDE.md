# MetricGate — Complete User & Operator Guide

MetricGate is a **Headless Semantic Layer + Pre-Action Metric Verification Engine** for PostgreSQL warehouses. It prevents AI agents, BI tools, and analysts from acting on silently corrupted numbers caused by 1:N chasm-trap joins, duplicate webhook ingestion, stale ETL pipelines, and partial-period comparisons.

---

## Table of Contents
1. [Core Concepts & Problem Statement](#1-core-concepts--problem-statement)
2. [Architecture & Request Lifecycle](#2-architecture--request-lifecycle)
3. [Installation, Database Setup & Running Locally](#3-installation-database-setup--running-locally)
4. [Split-Screen Workbench (`/`)](#4-split-screen-workbench-)
5. [Live Warehouse Sabotage Mode](#5-live-warehouse-sabotage-mode)
6. [Understanding the 5-Check Verification Pipeline & Verdicts](#6-understanding-the-5-check-verification-pipeline--verdicts)
7. [Authentication & RBAC (`/login`)](#7-authentication--rbac-login)
8. [Governed Semantic Schema Editor (`/schema`)](#8-governed-semantic-schema-editor-schema)
9. [Headless Verification API & API Key Manager (`/api-keys` & `/api/v1/query`)](#9-headless-verification-api--api-key-manager-api-keys--apiv1query)
10. [Immutable Verification Audit Ledger (`/audit`)](#10-immutable-verification-audit-ledger-audit)
11. [Production Hardening & Extending MetricGate](#11-production-hardening--extending-metricgate)
12. [Troubleshooting & Reference Commands](#12-troubleshooting--reference-commands)

---

## 1. Core Concepts & Problem Statement

Standard Text-to-SQL tools translate English directly into SQL against raw warehouse tables. In real SaaS data models (`customers` → `subscriptions` → `invoices` → `refunds`), this routinely fails silently:

| Failure Mode | What Naive Text-to-SQL Does | How MetricGate Prevents It |
|---|---|---|
| **Chasm-Trap 1:N Fan-Out** | Joins `subscriptions → invoices → refunds` directly, multiplying `invoices.amount_cents` by every refund (or dropping unrefunded invoices on `INNER JOIN`). | Compiles each fact model in an isolated CTE (`cte_invoices`, `cte_refunds`) along verified `many_to_one` join paths and stitches results via `cte_spine`. |
| **Duplicate Webhook Ingestion** | Sums duplicate rows with identical `external_webhook_id`, silently double-counting recent revenue. | Check #1 inspects `COUNT(*) vs COUNT(DISTINCT idempotency_key)`, enforces `BLOCKED`, and automatically computes reconciled numbers via `SELECT DISTINCT ON`. |
| **Stale ETL Lag** | Queries stale tables silently without warning executives that the last 48h of revenue are missing. | Check #2 checks `MAX(updated_at)` against each model's `freshnessSlaHours` (default `24h`) and monitors 7-day vs. 30-day null-rate spikes. |
| **Partial-Period Trap** | Reports a fake "-70% month-over-month crash" on day 8 of the month. | Check #4 checks `MAX(event_time)` coverage in the latest period; `<90%` elapsed triggers `WARN`. |
| **SQL Injection / Unsafe Tables** | Interpolates filters or allows arbitrary table/function access. | All filters bind as `$1, $2, ...` parameters; `node-sql-parser` AST guard rejects non-`SELECT`, multi-statements, dangerous functions, and non-`warehouse.*` tables. |

---

## 2. Architecture & Request Lifecycle

1. **Planner LLM (`src/lib/llm/planner.ts`)**: Converts natural language into a strict Zod-validated `SemanticQueryPlan` JSON object (never raw SQL).
2. **Deterministic CTE Compiler (`src/lib/semantic/compiler.ts`)**:
   - Expands derived measures (`net_mrr_usd`, `refund_rate_pct`) into required base measures.
   - Runs BFS over `joinGraph` allowing only `many_to_one` / `one_to_one` edges (`FanOutUnsafeJoinError` on `one_to_many`).
   - Emits isolated `cte_<model>` blocks joined via `cte_spine` (or `CROSS JOIN` for ungrouped scalars).
3. **AST Security Gate (`src/lib/semantic/ast-guard.ts`)**: Parses SQL with `node-sql-parser` (`PostgresQL` dialect) and blocks non-`SELECT`, stacked queries, dangerous functions (`pg_sleep`, `set_config`, `dblink`, etc.), and tables outside `warehouse.*`.
4. **Read-Only Execution (`src/lib/warehouse/postgres-adapter.ts`)**: Runs inside `BEGIN TRANSACTION READ ONLY` with `statement_timeout = 5000ms` and transaction-local sabotage settings.
5. **5-Check Verification Pipeline (`src/lib/verifier/pipeline.ts`)**: Streams Checks 1–5 and enforces a **non-overridable Deterministic Policy Gate**.
6. **Immutable Audit Log (`public.audit_logs`)**: Appends the question, semantic version, query plan, compiled SQL, sabotage flags, all 5 checks, verdict, and execution latency.

---

## 3. Installation, Database Setup & Running Locally

### Prerequisites
- Node.js `v20+` and `npm`
- A PostgreSQL / Supabase database (`DATABASE_URL`)
- A Groq API key (`GROQ_API_KEY`)

### Step 1: Configure Environment Variables
Copy `.env.example` to `.env.local` and set your credentials:
```env
DATABASE_URL="postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres"
WAREHOUSE_READONLY_DATABASE_URL=""
GROQ_API_KEY="gsk_..."
GROQ_MODEL="openai/gpt-oss-120b"
SESSION_SECRET="replace-with-32-byte-random-hex"
```
> **Note on `GROQ_MODEL`:** Set `GROQ_MODEL` to a JSON-mode-capable model enabled on your Groq organization (for example `openai/gpt-oss-120b` or `llama-3.3-70b-versatile`).

### Step 2: Install, Push Schema, Create Views & Seed Data
```powershell
npm install
npm run db:push
```
Next, execute [`sql/setup_warehouse_views_and_roles.sql`](sql/setup_warehouse_views_and_roles.sql) in the Supabase SQL Editor (or via `psql "$env:DATABASE_URL" -f sql/setup_warehouse_views_and_roles.sql`) to create the `warehouse.*` views.

Then run the deterministic seed script:
```powershell
npm run db:seed
```
This idempotently provisions:
- Workspace: `The Data Family Demo`
- Demo Users: `admin@metricgate.dev` (`admin`) and `analyst@metricgate.dev` (`analyst`)
- Active Semantic Schema `v1`
- `120` customers, `150` subscriptions, `1,296` invoices (`116` `dup_webhook` rows), and `573` refunds anchored relative to `NOW()`.

### Step 3: Start the Application
```powershell
# Development mode
npm run dev

# Or production mode
npm run build
npm run start
```
Visit `http://localhost:3000`.

---

## 4. Split-Screen Workbench (`/`)

The Workbench is immediately accessible **without signing in** so reviewers and stakeholders can test live queries right away.

1. **Choose Sabotage Toggles (Optional)**: Toggle any combination of the three fault injectors in the top bar.
2. **Use One-Click Executive Presets or Enter a Custom Question**:
   - **Preset 1:** *"What was Net MRR, gross billed revenue, and total refunds by plan tier over the last 90 days?"* — Demonstrates Chasm-Trap protection.
   - **Preset 2:** *"What was total gross billed revenue by plan tier this month compared to last month?"* — Demonstrates Duplicate Webhook blocking + auto-reconciliation and Partial-Period Trap detection.
   - **Preset 3:** *"Show active contracted MRR and gross billed revenue by customer region last month."* — Demonstrates Stale ETL SLA detection.
3. **Compare Left vs. Right Panels**:
   - **Left Panel (Naive Text-to-SQL)**: Runs raw DDL-only SQL against the exact same Postgres views. Whenever its primary numeric total diverges from MetricGate's verified/reconciled figure by more than `1%`, a red **`SILENT ERROR DETECTED`** banner displays the exact dollar and percentage error. Expand **Naive Generated SQL** to inspect the flawed join or filter.
   - **Right Panel (MetricGate Engine)**: Streams the 5 verification checks live via Server-Sent Events (`/api/query/stream`), displays the final Verdict Banner (`VERIFIED`, `WARN`, or `BLOCKED`), executive caveat, recommended action, result table, and expandable drawers for **Semantic Query Plan (JSON)** and **Compiled Fan-Out-Safe CTE SQL**.
   - **Auto-Reconciled Output Toggle**: When duplicate idempotency keys trigger Check #1, MetricGate automatically executes a deduplicated query (`SELECT DISTINCT ON (external_webhook_id)`) and provides a **Reconciled** / **Raw (Blocked)** toggle above the table.

---

## 5. Live Warehouse Sabotage Mode

Sabotage Mode is **100% concurrent-safe**: toggling switches never mutates database rows. Instead, `PostgresWarehouseAdapter` wraps every query in a transaction and calls:
```sql
SELECT set_config('app.sabotage_chasm', 'on' | 'off', true);
SELECT set_config('app.sabotage_dup', 'on' | 'off', true);
SELECT set_config('app.sabotage_stale', 'on' | 'off', true);
```
The `warehouse.*` views filter rows from `warehouse_raw.*` based on these transaction-local settings and never expose `scenario_tag`:
- **`Chasm-Trap Join`**: Exposes `chasm_extra` invoices and 3 partial refunds per add-on invoice for 25 Enterprise & Growth subscriptions.
- **`Duplicate Webhook Ingestion`**: Exposes `dup_webhook` rows duplicating recent paid invoices with identical `external_webhook_id` values.
- **`Stale ETL Lag (48h)`**: Hides rows with `updated_at > NOW() - INTERVAL '48 hours'`, shifting the view watermark ~52 hours behind `NOW()`.

---

## 6. Understanding the 5-Check Verification Pipeline & Verdicts

| Check | ID | What It Runs | Triggers `WARN` / `FAIL` When |
|---|---|---|---|
| **01** | `fanout_grain_guard` | Pre-join vs. post-join `COUNT(*)` + `COUNT(*) vs COUNT(DISTINCT idempotency_key)` | `FAIL (CRITICAL)` if join expands rows or `duplicateCount > 0` (also auto-reconciles). |
| **02** | `freshness_null_guard` | `MAX(updated_at)` lag vs. `freshnessSlaHours` + 7d vs. 30d null-rate comparison | `WARN` if lag `> 24h` or null-rate spikes `> 5pp`; `FAIL (CRITICAL)` if lag `> 72h` or no watermark. |
| **03** | `reconciliation_guard` | Recompiles query with `ungroupedControl: true` and sums dimensional groups | `FAIL (CRITICAL)` if relative drift `> 0.01%`. |
| **04** | `partial_period_guard` | Inspects `MAX(event_time)` in current calendar period for MoM / current-period queries | `WARN` if elapsed period coverage `< 90%`. |
| **05** | `adversarial_llm_verdict` | Separate skeptical LLM auditor reviewing SQL, sample rows, and Checks 1–4 | Produces plain-English `executiveCaveat` and `recommendedAction`. |

### Non-Overridable Policy Gate
The LLM in Check #5 **cannot** override deterministic failures:
- Any `CRITICAL` check in Checks 1–4 (or `llmVerdict === 'BLOCKED'`) ⇒ **`BLOCKED`**
- Otherwise, any `WARN` check in Checks 1–4 (or `llmVerdict === 'WARN'`) ⇒ **`WARN`**
- Otherwise ⇒ **`VERIFIED`**

---

## 7. Authentication & RBAC (`/login`)

Navigate to `/login` to sign in using HTTP-only cookie sessions (`mg_session`, SHA-256 hashed in `public.sessions`). Two one-click fill buttons are provided for evaluation:

| Role | Email | Password | Permissions |
|---|---|---|---|
| **Admin** | `admin@metricgate.dev` | `AdminPass123!` | Full access: run queries, view/edit/publish Semantic Schemas (`POST /api/schema`), create & revoke API Keys (`POST`/`DELETE /api/api-keys`), view Audit Log. |
| **Analyst** | `analyst@metricgate.dev` | `AnalystPass123!` | Read-only governance: run queries, view schemas, view API key metadata, view Audit Log. Mutating endpoints return `403 Forbidden`. |

---

## 8. Governed Semantic Schema Editor (`/schema`)

The Schema Registry displays the active version (`v1` by default) and full version history.

### Schema Structure
- **`models`**: Maps logical model names (`invoices`, `refunds`, `subscriptions`, `customers`) to `warehouse.*` views, `primaryKey`, optional `idempotencyKey`, `timestampCol`, `eventTimeCol`, `freshnessSlaHours`, `dimensions`, and `measures` (`sum`, `count`, `count_distinct`, `avg`, optional `filterSql`, `scaleDivisor`).
- **`derivedMeasures`**: Cross-model formulas (`net_mrr_usd`, `refund_rate_pct`) listing `dependsOn` base measures so each model is aggregated independently before subtraction/division.
- **`joinGraph`**: Directed edges with explicit cardinality (`many_to_one`, `one_to_one`, `one_to_many`). Only `many_to_one` and `one_to_one` edges are traversable by the compiler.

### Publishing a New Version (Admin Only)
1. Sign in as `admin@metricgate.dev`.
2. Edit the JSON in **Schema JSON Editor** — live Zod validation confirms `Valid SemanticSchema (Zod passed)`.
3. Inspect the **Line Diff vs. Active Version** panel at the bottom to review additions/removals.
4. Enter a concise **Change summary** and click **Publish New Version**. The new version becomes immediately active for all Workbench and Headless API queries.

---

## 9. Headless Verification API & API Key Manager (`/api-keys` & `/api/v1/query`)

Use `/api/v1/query` to gate downstream AI agents, Slack bots, automated email digests, or CI pipelines on verified metrics.

### Managing Keys (`/api-keys`)
1. Sign in as **Admin** (`admin@metricgate.dev`) and navigate to `/api-keys`.
2. Enter a **Key Label** (e.g. `Billing Agent Prod`) and **Rate Limit (req/min)** (default `20`), then click **Create API Key**.
3. Copy the `mg_live_...` raw key from the green callout — it is hashed with SHA-256 (`api_keys.key_hash`) and **never shown again**.
4. Use the built-in **Live cURL & Headless API Tester** at the bottom of `/api-keys` to test requests directly in the browser, or click **Revoke** on any key to immediately invalidate it (`revoked_at` timestamp set).

### Endpoint Reference: `POST /api/v1/query`

**Headers:**
- `Authorization: Bearer mg_live_...` (required)
- `Content-Type: application/json`

**Request Body:**
```json
{
  "question": "What was Net MRR by plan tier over the last 90 days?",
  "sabotage": {
    "chasmTrap": false,
    "duplicateWebhook": false,
    "staleEtl": false
  }
}
```

**Response (`200 OK`):**
Includes `X-RateLimit-Limit` and `X-RateLimit-Remaining` headers plus:
```json
{
  "requestId": "uuid",
  "verdict": "VERIFIED | WARN | BLOCKED",
  "caveat": "Executive summary of data trustworthiness...",
  "recommendedAction": "Concrete next step...",
  "semanticAlignmentNotes": "...",
  "semanticVersion": 1,
  "semanticPlan": { "...": "..." },
  "compiledSql": "WITH cte_invoices AS (...)",
  "data": [ { "plan_tier": "enterprise", "net_mrr_usd": 374850 } ],
  "reconciledData": null,
  "checks": [ { "id": "fanout_grain_guard", "status": "PASS", "...": "..." } ],
  "executionMs": 14200
}
```
If `rateLimitPerMin` is exceeded within the current UTC minute (`YYYY-MM-DDTHH:MM` bucket in `rate_limit_buckets`), the API returns **`429 Too Many Requests`** with a `Retry-After` header. Revoked or invalid tokens return **`401 Unauthorized`**.

### Example Clients

**cURL (PowerShell / Bash):**
```bash
curl -X POST "http://localhost:3000/api/v1/query" \
  -H "Authorization: Bearer mg_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"question": "What was Net MRR by plan tier over the last 90 days?"}'
```

**TypeScript / Node.js Agent Gate:**
```ts
const res = await fetch("http://localhost:3000/api/v1/query", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.METRICGATE_API_KEY}`,
  },
  body: JSON.stringify({
    question: "What was Net MRR by plan tier over the last 90 days?",
  }),
});

const payload = await res.json();
if (payload.verdict === "BLOCKED") {
  // Refuse automated action; use payload.reconciledData or alert on-call with payload.caveat
  throw new Error(`MetricGate BLOCKED action: ${payload.caveat}`);
}
```

**Python:**
```python
import requests

resp = requests.post(
    "http://localhost:3000/api/v1/query",
    headers={"Authorization": "Bearer mg_live_YOUR_KEY"},
    json={"question": "What was Net MRR by plan tier over the last 90 days?"},
    timeout=45,
)
resp.raise_for_status()
body = resp.json()
print(body["verdict"], body["caveat"])
```

---

## 10. Immutable Verification Audit Ledger (`/audit`)

Every execution from the Workbench (`actorType: "demo"` or `"user"`) and Headless API (`actorType: "api_key"`) is written to `public.audit_logs`.
- Navigate to `/audit` to filter runs by `ALL`, `VERIFIED`, `WARN`, or `BLOCKED`.
- Click any row to expand all 5 check verdicts/summaries and inspect the exact `Compiled CTE SQL` executed against PostgreSQL.
- `audit_logs` has no update or delete endpoints (`POST /api/audit` returns `405 Method Not Allowed`).

---

## 11. Production Hardening & Extending MetricGate

1. **Dedicated Read-Only Warehouse Role**:
   Uncomment the `metricgate_ro` block in [`sql/setup_warehouse_views_and_roles.sql`](sql/setup_warehouse_views_and_roles.sql), set a strong password, and configure `WAREHOUSE_READONLY_DATABASE_URL` in `.env.local` so warehouse queries run under a role with **zero access** to `public.*` (API keys, sessions, users) and `warehouse_raw.*`.
2. **Adding New Models or Metrics**:
   Create your view inside `warehouse.*`, add its table name to `DEFAULT_ALLOWED_WAREHOUSE_TABLES` in [`src/lib/semantic/ast-guard.ts`](src/lib/semantic/ast-guard.ts), and publish a new semantic schema version via `/schema` with `many_to_one` join edges.
3. **Snowflake Support**:
   [`src/lib/warehouse/snowflake-adapter.ts`](src/lib/warehouse/snowflake-adapter.ts) implements the `WarehouseAdapter` interface with typed Snowflake session parameters (`STATEMENT_TIMEOUT_IN_SECONDS = 5`) and `INFORMATION_SCHEMA.TABLES` freshness SQL generation as the integration blueprint for Snowflake deployments.

---

## 12. Troubleshooting & Reference Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start local development server |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |
| `npm test` | Run Vitest unit suite (`compiler`, `ast-guard`, `verifier`, `security-rbac`) |
| `npm run build` | Build Next.js production bundle |
| `npm run db:push` | Push Drizzle schema to PostgreSQL |
| `npm run db:seed` | Deterministically re-seed demo workspace, users, schema v1, and warehouse data |

- **Groq `404 model_not_found`:** Update `GROQ_MODEL` in `.env.local` to a model enabled on your Groq account (e.g., `openai/gpt-oss-120b`).
- **Groq `429 rate_limit_exceeded` (TPM burst):** Built-in rate-limit backoff in `src/lib/llm/groq.ts` automatically waits and retries up to 3 times.
- **Database empty / missing views error:** Re-run `npm run db:push`, execute [`sql/setup_warehouse_views_and_roles.sql`](sql/setup_warehouse_views_and_roles.sql), and run `npm run db:seed`.
