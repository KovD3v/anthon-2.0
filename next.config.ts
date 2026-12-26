import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withPostHogConfig } from "@posthog/nextjs-config";
import type { NextConfig } from "next";

const projectRoot = dirname(fileURLToPath(import.meta.url));

function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const additionalAllowedDevOrigins = process.env.NEXT_ALLOWED_DEV_ORIGINS?.split(
  ",",
)
  .map((origin) => origin.trim())
  .filter(Boolean);

const allowedDevOrigins = ["**.*", ...(additionalAllowedDevOrigins ?? [])];

const nextConfig: NextConfig = {
  /* config options here */
  allowedDevOrigins,
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Content-Security-Policy",
            value: "default-src 'self'; script-src 'self'",
          },
        ],
      },
    ];
  },
  cacheComponents: true,
  reactCompiler: true,
  experimental: {
    exposeTestingApiInProductionBuild: process.env.EXPOSE_TESTING_API === "1",
  },
  turbopack: {
    root: projectRoot,
    resolveAlias: {
      // Clerk also bundles its Pages Router provider, which this app never runs.
      "next/router": {
        browser: "./src/components/providers/pages-router-stub.ts",
      },
      "next/script": {
        browser: "./src/components/providers/pages-router-stub.ts",
      },
      // The AI SDK imports these at its top level, but only the server uses them.
      "@ai-sdk/gateway": {
        browser: "./src/components/providers/ai-gateway-browser-stub.ts",
      },
      "zod/v3": {
        browser: "./src/components/providers/zod-v3-browser-stub.ts",
      },
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "img.clerk.com",
      },
      {
        protocol: "https",
        hostname: "*.public.blob.vercel-storage.com",
      },
    ],
  },
  serverExternalPackages: ["pg"],
};

// The isolated billing sandbox does not upload source maps or require analytics credentials.
export default process.env.POSTHOG_UPLOAD_SOURCEMAPS === "1" &&
!(
  process.env.BILLING_PROVIDER === "stripe_test" &&
  process.env.VERCEL_ENV !== "production"
)
  ? withPostHogConfig(nextConfig, {
      personalApiKey: getRequiredEnv("POSTHOG_PERSONAL_API_KEY"),
      projectId: getRequiredEnv("POSTHOG_PROJECT_ID"),
      host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
      sourcemaps: {
        deleteAfterUpload: true,
      },
    })
  : nextConfig;
