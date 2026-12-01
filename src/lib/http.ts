import "server-only";
import { NextResponse } from "next/server";
import { dbConfigured } from "@/lib/db";

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status });
export const problem = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ ok: false, error, ...extra }, { status });

export function requireDb() {
  return dbConfigured() ? null : problem(503, "Database is not configured (DATABASE_URL). See README → Supabase setup.");
}

/** Wraps a handler so no request can crash the app with an unhandled error page. */
export function safe<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      console.error(e);
      return problem(500, (e as Error).message || "Unexpected error");
    }
  };
}
