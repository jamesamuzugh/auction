/** @type {import('next').NextConfig} */
const nextConfig = {
  // A self-contained server (.next/standalone/server.js) with only the node_modules it needs, so the
  // site can be built on one machine and copied to a small host (cPanel, VPS) without npm install there.
  output: "standalone",
  // SQLite for Node 20 (see src/lib/db.ts): load it and its .wasm file from node_modules at runtime.
  serverExternalPackages: ["node-sqlite3-wasm"],
  // node-sqlite3-wasm reads its .wasm file at runtime, which the file tracer can't see.
  outputFileTracingIncludes: { "/**": ["./node_modules/node-sqlite3-wasm/dist/*.wasm"] },
  experimental: { serverActions: { bodySizeLimit: "6mb" } },
};

export default nextConfig;
