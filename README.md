# MetricGate

**Headless Semantic Layer + Pre-Action Metric Verification Engine**

MetricGate prevents silent AI analytics hallucinations (Chasm-Trap 1:N fan-out joins, duplicate webhook ingestion, stale ETL pipelines, and partial-period traps) by compiling natural language into a **strict Zod-validated `SemanticQueryPlan`** and executing **fan-out-safe CTE-isolated PostgreSQL** verified by a **5-stage Pre-Action Verification Pipeline**.

---

## Architecture Overview

```text
Natural Language Question
   │
   ├─► Left Panel (Comparison Baseline): Naive Text-to-SQL (raw view DDL only)
   │
   └─► Right Panel (MetricGate Engine):
         1. Planner LLM (Groq) ──► SemanticQueryPlan JSON (never raw SQL)
         2. Deterministic Compiler ──► CTE-Isolated Fan-Out-Safe SQL + AST Guard
         3. Postgres READ ONLY Execution (5s timeout + concurrent-safe sabotage views)
         4. Pre-Action Verification Engine:
              [Check 1] Fan-Out Join Count + Idempotency Key Duplicate Guard (+ Auto-Reconcile)
              [Check 2] Freshness SLA (<24h) + 7d vs 30d Null-Spike Detector
              [Check 3] Ungrouped Canonical Reconciliation Control (<=0.01% drift)
              [Check 4] Partial-Period Trap Detector (<90% elapsed period -> WARN)
              [Check 5] Adversarial LLM Auditor + Non-Overridable Policy Gate
         5. Immutable Audit Log (`public.audit_logs`)
```

---

## Tech Stack

- **Framework:** Next.js 15 (App Router, `nodejs` runtime), React 19, TypeScript (`strict: true`), Tailwind CSS
- **Database:** PostgreSQL (Supabase Postgres) + Drizzle ORM + `postgres` (`prepare: false`)
- **Validation & Security:** `zod`, `node-sql-parser` (PostgreSQL AST whitelist), `bcryptjs`, SHA-256 API keys + Postgres sliding-minute rate limiter
- **LLM:** Groq SDK (`llama-3.3-70b-versatile` or `GROQ_MODEL`)
- **Testing:** Vitest + `tsx`

---

## Local Setup (Windows 11 / macOS / Linux)

### 1. Install Dependencies & Configure Environment
```bash
npm install
```

Copy `.env.example` to `.env.local` and fill in your Supabase `DATABASE_URL` and `GROQ_API_KEY`:
```env
DATABASE_URL="postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres"
WAREHOUSE_READONLY_DATABASE_URL=""
GROQ_API_KEY="gsk_..."
GROQ_MODEL="llama-3.3-70b-versatile"
SESSION_SECRET="replace-with-32-byte-random-hex"
```

### 2. Provision Database Schema, Views & Deterministic Seed Data
1. Push Drizzle control-plane & `warehouse_raw` tables:
   ```bash
   npm run db:push
   ```
2. Run [`sql/setup_warehouse_views_and_roles.sql`](sql/setup_warehouse_views_and_roles.sql) in the Supabase SQL Editor (or via `psql "$DATABASE_URL" -f sql/setup_warehouse_views_and_roles.sql`) to create the `warehouse.*` views and optional `metricgate_ro` read-only role.
3. Seed workspace, RBAC users, active semantic schema v1, and SaaS warehouse data:
   ```bash
   npm run db:seed
   ```

### 3. Run Development Server & Verification
```bash
npm run dev
```
Open `http://localhost:3000` for the zero-login Split-Screen Workbench.

Demo accounts for RBAC testing on `/login`:
- **Admin:** `admin@metricgate.dev` / `AdminPass123!`
- **Analyst:** `analyst@metricgate.dev` / `AnalystPass123!`

---

## Verification & Quality Gates

```bash
npm run typecheck
npm test
npm run build
```
