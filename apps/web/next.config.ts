import type { NextConfig } from "next";

const config: NextConfig = {
  experimental: { proxyClientMaxBodySize: "13mb" },
  async rewrites() {
    const apiOrigin = process.env.API_ORIGIN ?? "http://127.0.0.1:3001";
    return [{ source: "/api/:path*", destination: `${apiOrigin}/:path*` }];
  },
};

export default config;
