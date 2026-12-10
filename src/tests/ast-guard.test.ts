import { describe, expect, it } from "vitest";
import {
  SqlSecurityError,
  assertSafeReadOnlySql,
} from "@/lib/semantic/ast-guard";

describe("SQL AST Security Guard", () => {
  it("allows valid CTE SELECT queries referencing whitelisted warehouse.* views", () => {
    const sql = `
      WITH cte_invoices AS (
        SELECT
          j_subscriptions.plan_tier AS plan_tier,
          COALESCE(SUM(CASE WHEN base_invoices.status = 'paid' THEN base_invoices.amount_cents ELSE 0 END), 0) / 100.0 AS gross_billed_usd
        FROM warehouse.invoices AS base_invoices
        LEFT JOIN warehouse.subscriptions AS j_subscriptions
          ON base_invoices.subscription_id = j_subscriptions.id
        WHERE base_invoices.issued_at >= $1
        GROUP BY j_subscriptions.plan_tier
      )
      SELECT plan_tier, gross_billed_usd
      FROM cte_invoices
      ORDER BY gross_billed_usd DESC
      LIMIT $2
    `;

    const result = assertSafeReadOnlySql(sql);
    expect(result.safe).toBe(true);
    expect(result.tablesReferenced).toEqual([
      "warehouse.invoices",
      "warehouse.subscriptions",
    ]);
  });

  it("rejects DDL and DML statements (DROP, DELETE, UPDATE, INSERT)", () => {
    expect(() =>
      assertSafeReadOnlySql("DROP TABLE warehouse.invoices")
    ).toThrow(SqlSecurityError);
    expect(() =>
      assertSafeReadOnlySql("DELETE FROM warehouse.invoices WHERE id = '1'")
    ).toThrow(SqlSecurityError);
    expect(() =>
      assertSafeReadOnlySql(
        "UPDATE warehouse.invoices SET amount_cents = 0 WHERE id = '1'"
      )
    ).toThrow(SqlSecurityError);
    expect(() =>
      assertSafeReadOnlySql(
        "INSERT INTO warehouse.customers (id) VALUES ('evil')"
      )
    ).toThrow(SqlSecurityError);
  });

  it("rejects stacked multi-statement SQL queries", () => {
    expect(() =>
      assertSafeReadOnlySql(
        "SELECT id FROM warehouse.invoices; SELECT id FROM warehouse.customers"
      )
    ).toThrow(SqlSecurityError);

    expect(() =>
      assertSafeReadOnlySql(
        "SELECT id FROM warehouse.invoices; DROP TABLE warehouse.customers"
      )
    ).toThrow(SqlSecurityError);
  });

  it("rejects dangerous PostgreSQL functions such as pg_sleep and set_config", () => {
    expect(() =>
      assertSafeReadOnlySql("SELECT pg_sleep(5) FROM warehouse.customers")
    ).toThrow(SqlSecurityError);

    expect(() =>
      assertSafeReadOnlySql(
        "SELECT set_config('app.sabotage_chasm', 'on', true) FROM warehouse.customers"
      )
    ).toThrow(SqlSecurityError);
  });

  it("rejects queries targeting non-whitelisted schemas like public.api_keys or warehouse_raw.invoices", () => {
    expect(() =>
      assertSafeReadOnlySql("SELECT key_hash FROM public.api_keys")
    ).toThrow(SqlSecurityError);

    expect(() =>
      assertSafeReadOnlySql(
        "SELECT id, scenario_tag FROM warehouse_raw.invoices"
      )
    ).toThrow(SqlSecurityError);
  });
});
