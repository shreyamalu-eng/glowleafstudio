"use client";
import { useState } from "react";
import { createBrowserClient } from "@supabase/ssr";
import { Button, Card, Notice } from "@/components/ui";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sent" | "error">("idle");
  const [err, setErr] = useState("");
  async function send() {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) { setState("error"); setErr("Supabase Auth is not configured."); return; }
    const sb = createBrowserClient(url, key);
    const next = new URLSearchParams(window.location.search).get("next") ?? "/";
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}` } });
    if (error) { setState("error"); setErr(error.message); } else setState("sent");
  }
  return (
    <div className="mx-auto mt-16 max-w-sm">
      <Card className="space-y-3 p-5">
        <h1 className="text-base font-semibold">Sign in to Creator Desk</h1>
        <p className="text-xs text-ink-soft">We&apos;ll email you a sign-in link.</p>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@glowleaf.in"
          className="h-8 w-full rounded-md border border-line px-2.5 text-[13px] focus:border-forest focus:outline-none" />
        <Button className="w-full" onClick={send} disabled={!email}>Send sign-in link</Button>
        {state === "sent" && <Notice tone="good">Check your inbox.</Notice>}
        {state === "error" && <Notice tone="error">{err}</Notice>}
      </Card>
    </div>
  );
}
