import "server-only";
import postgres from "postgres";

type Sql = postgres.Sql<Record<string, never>>;
const g = globalThis as unknown as { __glowleafSql?: Sql };

export function dbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

/** Server-side Postgres connection (Supabase transaction pooler compatible). */
export function db(): Sql {
  if (!g.__glowleafSql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not configured");
    g.__glowleafSql = postgres(url, {
      prepare: false, // required for Supabase's transaction pooler (port 6543)
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      idle_timeout: 20,
      connect_timeout: 15,
      types: { numeric: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) } },
      onnotice: () => {},
    }) as unknown as Sql;
  }
  return g.__glowleafSql;
}

export type Tx = postgres.TransactionSql<Record<string, never>>;
