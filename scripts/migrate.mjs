// Applies supabase/migrations/*.sql in order, once each. Usage: DATABASE_URL=... npm run db:migrate
// (Equivalent to `supabase db push` for people not using the Supabase CLI.)
import fs from "fs";
import path from "path";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(1); }
const sql = postgres(url, { prepare: false, max: 1, onnotice: (n) => console.log("  notice:", n.message) });
const dir = path.join(process.cwd(), "supabase/migrations");
await sql`create table if not exists _glowleaf_migrations (name text primary key, applied_at timestamptz not null default now())`;
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  const [done] = await sql`select 1 from _glowleaf_migrations where name = ${f}`;
  if (done) { console.log(`= ${f}`); continue; }
  await sql.begin(async (tx) => {
    await tx.unsafe(fs.readFileSync(path.join(dir, f), "utf8"));
    await tx`insert into _glowleaf_migrations (name) values (${f})`;
  });
  console.log(`+ ${f}`);
}
await sql.end();
