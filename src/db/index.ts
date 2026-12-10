import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import * as schema from "./schema";

export type AppDb = PostgresJsDatabase<typeof schema>;

const globalForDb = globalThis as unknown as {
  appSql?: Sql;
  appDb?: AppDb;
  warehouseSql?: Sql;
};

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not configured. Set it in .env.local to connect to PostgreSQL."
    );
  }
  return url;
}

export function getAppSql(): Sql {
  if (!globalForDb.appSql) {
    const url = requireDatabaseUrl();
    globalForDb.appSql = postgres(url, {
      prepare: false,
      max: 10,
      idle_timeout: 20,
      connect_timeout: 15,
    });
  }
  return globalForDb.appSql;
}

export function getDb(): AppDb {
  if (!globalForDb.appDb) {
    globalForDb.appDb = drizzle(getAppSql(), { schema });
  }
  return globalForDb.appDb;
}

export function getWarehouseSql(): Sql {
  if (!globalForDb.warehouseSql) {
    const roUrl = process.env.WAREHOUSE_READONLY_DATABASE_URL?.trim();
    const url = roUrl && roUrl.length > 0 ? roUrl : requireDatabaseUrl();
    globalForDb.warehouseSql = postgres(url, {
      prepare: false,
      max: 10,
      idle_timeout: 20,
      connect_timeout: 15,
    });
  }
  return globalForDb.warehouseSql;
}
