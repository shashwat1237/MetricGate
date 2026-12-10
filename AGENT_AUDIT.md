# MetricGate Engineering Audit Log

This document records genuine bugs and environment incompatibilities caught and fixed during development, typechecking, unit testing, and production build verification.

---

## 1. `node-sql-parser` PostgreSQL Grammar Rejections on Spine Joins & Array Filters

- **Symptom:** Initial verification of `node-sql-parser` (`database: "PostgresQL"`) threw syntax errors on `IS NOT DISTINCT FROM` (`Expected "(", "--", ".", "/*", or [ \t\n\r] but "F" found`) and `= ANY($1::text[])` (`but ":" found`).
- **Root Cause:** `node-sql-parser`'s PostgreSQL PEG grammar does not support the `IS NOT DISTINCT FROM` predicate or `::type[]` inline cast syntax on parameter placeholders (`$1`).
- **Fix:**
  - Updated [`src/lib/semantic/compiler.ts`](src/lib/semantic/compiler.ts) to emit `COALESCE(CAST(cte_spine.<col> AS TEXT), '__MG_NULL__') = COALESCE(CAST(cte_<model>.<col> AS TEXT), '__MG_NULL__')` for NULL-safe multi-CTE spine joins.
  - Updated `in` filter compilation to emit `IN ($k, $k+1, ...)` with individual bound parameters rather than `ANY($k::text[])`.
  - Retained `assertSafeReadOnlySql(...)` validation at the end of `compileSemanticPlan` so every compiled query is guaranteed to parse cleanly through the AST guard.
- **Regression Prevention:** [`src/tests/compiler.test.ts`](src/tests/compiler.test.ts) and [`src/tests/ast-guard.test.ts`](src/tests/ast-guard.test.ts).

---

## 2. TypeScript Excess-Property Error on `assertAdminUser` RBAC Helper

- **Symptom:** Running `npm run typecheck` (`tsc --noEmit`) failed with `TS2353: Object literal may only specify known properties, and 'id' does not exist in type 'Pick<AuthenticatedUser, "role">'` in `src/tests/security-rbac.test.ts`.
- **Root Cause:** `assertAdminUser` in [`src/lib/auth/session.ts`](src/lib/auth/session.ts) typed its parameter as `Pick<AuthenticatedUser, "role"> | null | undefined`, causing TypeScript's excess-property check to reject object literals containing `id`, `email`, `workspaceId`, and `workspaceName`.
- **Fix:** Updated `assertAdminUser` to use a generic structural constraint `<T extends { role: UserRole }>(user: T | null | undefined): asserts user is T & { role: "admin" }`.
- **Regression Prevention:** [`src/tests/security-rbac.test.ts`](src/tests/security-rbac.test.ts) and `npm run typecheck`.

---

## 3. Missing `typescript` DevDependency for `tsc --noEmit`

- **Symptom:** Running `npm run typecheck` initially failed with `'tsc' is not recognized as an internal or external command`.
- **Root Cause:** `package.json` omitted `typescript` from `devDependencies`.
- **Fix:** Added `"typescript": "^5.7.3"` to `devDependencies` in [`package.json`](package.json).
- **Regression Prevention:** `npm run typecheck` runs cleanly in CI and local Windows shells.

---

## 4. Windows Application Control Blocking Rollup Native `.node` Addon in Vitest

- **Symptom:** Running `npm test` (`vitest run`) threw `ERR_DLOPEN_FAILED: An Application Control policy has blocked this file ... rollup.win32-x64-msvc.node`.
- **Root Cause:** Windows Application Control / Smart App Control blocked unsigned native N-API `.node` binaries inside `node_modules/@rollup/rollup-win32-x64-msvc`.
- **Fix:** Configured `"overrides": { "rollup": "npm:@rollup/wasm-node@^4.70.1" }` in [`package.json`](package.json) and reinstalled so Vitest/Vite executes Rollup via pure WebAssembly without native `.node` binaries.
- **Regression Prevention:** `npm test` executes all 4 test suites (16 tests) cleanly on Windows 11.

---

## 5. Groq Account Model Availability & Free-Tier TPM Rate-Limit Handling

- **Symptom:** Live E2E SSE verification against Groq initially failed with `404 model_not_found` for `llama-3.3-70b-versatile`, and subsequent back-to-back queries hit `429 rate_limit_exceeded` (8,000 TPM limit on `openai/gpt-oss-120b`).
- **Root Cause:** The configured Groq API key only had `openai/gpt-oss-120b` / `openai/gpt-oss-20b` enabled, and pretty-printed JSON prompts combined with back-to-back requests exceeded the 8,000 TPM burst limit.
- **Fix:**
  - Set `GROQ_MODEL="openai/gpt-oss-120b"` in `.env.local` (matching available models on the account).
  - Compacted JSON prompt payloads in [`src/lib/llm/planner.ts`](src/lib/llm/planner.ts) and [`src/lib/llm/adversarial-verifier.ts`](src/lib/llm/adversarial-verifier.ts) to reduce token consumption.
  - Added 429 `try again in Xms/Xs` backoff retry handling in [`src/lib/llm/groq.ts`](src/lib/llm/groq.ts).
- **Regression Prevention:** Verified via `npm run typecheck`, `npm test`, `npm run build`, and live SSE requests across Clean, Chasm-Trap, Duplicate Webhook + Partial Period, and Stale ETL modes against Supabase Postgres.

---

## 6. Responsive Overflow in Navbar & Audit Check Grid at ~860px Viewport Width

- **Symptom:** End-to-end visual browser QA caught two layout bugs at ~860px viewport width: (a) when signed in, `Navbar` links wrapped onto two lines and pushed the `Sign Out` button past the right edge, and (b) the expanded 5-column check grid in `AuditLogClient` squeezed check IDs and status badges (`fanout_grain_guardPASS`, `adversarial_llm_verdictWARN`) with zero gap.
- **Root Cause:** `Navbar.tsx` displayed the full email badge at `sm:` without `whitespace-nowrap` on nav links, and `AuditLogClient.tsx` used `md:grid-cols-5` without `gap-1.5` or `truncate`.
- **Fix:**
  - Updated [`src/components/Navbar.tsx`](src/components/Navbar.tsx) to enforce `whitespace-nowrap shrink-0` on nav links/buttons and display the user email pill at `lg:flex`.
  - Updated [`src/components/AuditLogClient.tsx`](src/components/AuditLogClient.tsx) to use `sm:grid-cols-2 lg:grid-cols-5`, `min-w-0`, `truncate`, and `gap-1.5`.
- **Regression Prevention:** Re-verified visually via the headless browser QA agent at `http://localhost:3000/audit`.


