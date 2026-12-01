import "server-only";

function opt(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

export const env = {
  databaseUrl: () => opt("DATABASE_URL"),
  supabaseUrl: () => opt("NEXT_PUBLIC_SUPABASE_URL"),
  supabaseServiceKey: () => opt("SUPABASE_SERVICE_ROLE_KEY"),
  geminiKey: () => opt("GEMINI_API_KEY"),
  geminiModel: () => opt("GEMINI_MODEL") ?? "gemini-3.8-flash",
  googleClientId: () => opt("GOOGLE_CLIENT_ID"),
  googleClientSecret: () => opt("GOOGLE_CLIENT_SECRET"),
  googleRedirectUri: () => opt("GOOGLE_REDIRECT_URI") ?? `${appUrl()}/api/gmail/oauth/callback`,
  pubsubTopic: () => opt("GMAIL_PUBSUB_TOPIC"),
  pubsubVerificationToken: () => opt("PUBSUB_VERIFICATION_TOKEN"),
  pubsubAudience: () => opt("PUBSUB_AUDIENCE"),
  tokenEncryptionKey: () => opt("TOKEN_ENCRYPTION_KEY"),
  cronSecret: () => opt("CRON_SECRET"),
  requireAuth: () => opt("REQUIRE_AUTH") === "true",
  appUrl,
};

function appUrl(): string {
  const v = opt("APP_URL") ?? (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");
  return v.replace(/\/$/, "");
}

export function requireEnv(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}
