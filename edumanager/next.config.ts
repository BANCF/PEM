import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["firebase-admin", "exceljs"],
  allowedDevOrigins: ["127.0.0.1", "localhost"],
};

export default nextConfig;
