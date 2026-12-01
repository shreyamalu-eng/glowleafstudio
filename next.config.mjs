/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ["postgres", "imapflow", "nodemailer", "mailparser"],
  // Ship the SQL migrations with the setup endpoint so it can apply them.
  outputFileTracingIncludes: { "/api/admin/setup": ["./supabase/migrations/*.sql"] },
  poweredByHeader: false,
  async headers() {
    return [{ source: "/(.*)", headers: [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ] }];
  },
};
export default nextConfig;
