import type { NextConfig } from "next";

const apiOrigin = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";
const r2Origin = process.env.NEXT_PUBLIC_R2_PUBLIC_URL ?? "";

const connectSources = ["'self'", apiOrigin, "https://*.r2.cloudflarestorage.com"]
  .filter(Boolean)
  .join(" ");
const imgSources = ["'self'", "data:", "blob:", r2Origin, "https://*.r2.dev"]
  .filter(Boolean)
  .join(" ");

const cspHeader = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  `img-src ${imgSources}`,
  `connect-src ${connectSources}`,
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  images: {
    unoptimized: true, // Cloudflare Pages compatible
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: cspHeader },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      {
        source: "/(auth|dashboard|listings/new|contacts|admin)(.*)",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
