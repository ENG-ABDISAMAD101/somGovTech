import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  transpilePackages: ['@somgov/shared', '@somgov/ui'],
  reactStrictMode: true,
  // Allow BRIDGE_URL (no NEXT_PUBLIC_ prefix) to feed the browser build.
  env: {
    NEXT_PUBLIC_BRIDGE_URL:
      process.env.NEXT_PUBLIC_BRIDGE_URL ||
      process.env.BRIDGE_URL ||
      process.env.NEXT_PUBLIC_CCTV_URL ||
      'http://localhost:5000',
  },
  async redirects() {
    return [{ source: '/admin', destination: '/command', permanent: false }]
  },
}

export default nextConfig
