/** @type {import('next').NextConfig} */
const production = process.env.NODE_ENV === 'production';

const csp = [
  "default-src 'self'",
  // Next.js injects inline bootstrap scripts; no remote scripts are allowed.
  `script-src 'self' 'unsafe-inline'${production ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const nextConfig = {
  // Type checking runs separately (npm run typecheck, TypeScript 7).
  typescript: { ignoreBuildErrors: true },
  poweredByHeader: false,
  // Do not let `next dev` write instruction blocks into AGENTS.md.
  agentRules: false,
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  outputFileTracingIncludes: {
    '/**': ['./db/migrations/*.sql', './config/*.json', './fixtures/cases/*.json', './package.json'],
  },
  experimental: { serverActions: { bodySizeLimit: '50mb' }, agentUpgrade: false },
  async headers() {
    return [
      {
        source: '/((?!assessments/[^/]+/files/).*)',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        ],
      },
    ];
  },
};
export default nextConfig;
