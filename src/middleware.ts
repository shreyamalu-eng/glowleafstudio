import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

/**
 * Optional sign-in gate (REQUIRE_AUTH=true). Off by default so the evaluation link opens without a login wall.
 * Machine endpoints (cron, Pub/Sub, OAuth callback, health) are always reachable and authenticate themselves.
 */
const PUBLIC = [/^\/login/, /^\/auth\//, /^\/api\/cron\//, /^\/api\/gmail\/push/, /^\/api\/gmail\/oauth\/callback/, /^\/api\/health/, /^\/_next\//, /^\/favicon/];

export async function middleware(req: NextRequest) {
  if (process.env.REQUIRE_AUTH !== "true") return NextResponse.next();
  if (PUBLIC.some((r) => r.test(req.nextUrl.pathname))) return NextResponse.next();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return NextResponse.next();
  let res = NextResponse.next({ request: req });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => req.cookies.set(name, value));
        res = NextResponse.next({ request: req });
        list.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
      },
    },
  });
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    if (req.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ ok: false, error: "Sign in required" }, { status: 401 });
    const login = req.nextUrl.clone();
    login.pathname = "/login";
    login.searchParams.set("next", req.nextUrl.pathname);
    return NextResponse.redirect(login);
  }
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
