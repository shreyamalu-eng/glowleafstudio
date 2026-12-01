import Link from "next/link";
import { Notice } from "./ui";

export function SetupNotice({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="mb-6">
      <Notice tone="warn" title="Backend not reachable">
        {error.includes("DATABASE_URL")
          ? <>The app is running but no database is configured yet. Set <code>DATABASE_URL</code> and run the Supabase migrations (see README).</>
          : <>Could not load data: {error}</>}{" "}
        <Link className="underline" href="/settings">Open settings</Link>
      </Notice>
    </div>
  );
}
