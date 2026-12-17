/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Lets a verification build or test server use its own output folder without touching a running server's .next.
  distDir: process.env.AJM_NEXT_DIST_DIR || ".next",
  // A lockfile in the parent folder would otherwise be taken for the project root.
  turbopack: { root: import.meta.dirname },
  // Native and WebAssembly packages used by the face-search backend: load them with Node's require, unbundled.
  serverExternalPackages: ["@electric-sql/pglite", "@electric-sql/pglite-pgvector", "onnxruntime-node", "sharp", "pg"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // The camera is only used by this site's own /find page.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" }
        ]
      },
      { source: "/api/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex" }] }
    ];
  }
};
export default nextConfig;
