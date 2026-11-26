import type { NextConfig } from "next";

const config: NextConfig = {
  experimental: { proxyClientMaxBodySize: "13mb" },
  async rewrites() {
    return [{ source: "/api/:path*", destination: "http://127.0.0.1:3001/:path*" }];
  },
};

export default config;
