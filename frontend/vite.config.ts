import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // Mesh and the off-chain library use Node globals (Buffer, process, stream) that a browser lacks.
    // Vitest runs in Node, whose own Buffer the polyfill would replace and break.
    ...(mode === "test"
      ? []
      : [
          nodePolyfills({
            globals: { global: true, process: true, Buffer: true },
            // The stand-in for vm calls eval, and nothing here needs vm.
            exclude: ["vm"],
          }),
        ]),
  ],
  // The library is linked from its own folder, so share one copy of Mesh with the dashboard.
  // @contracts-library/meshjs imports the polyfill shims from a folder that has no copy of the plugin.
  resolve: {
    dedupe: ["@meshsdk/core", "@meshsdk/core-cst"],
    alias: {
      // asn1.js imports vm for a runtime feature nothing here uses.
      vm: fileURLToPath(new URL("./src/lib/empty.ts", import.meta.url)),
      "vite-plugin-node-polyfills/shims": fileURLToPath(
        new URL(
          "./node_modules/vite-plugin-node-polyfills/shims",
          import.meta.url,
        ),
      ),
    },
  },
  // The dashboard chunk carries all of Mesh and the library, and nothing cheap splits it further.
  build: { target: "es2022", chunkSizeWarningLimit: 20_000 },
  // Vite would find these shims only while the page loads, then re-bundle and reload it.
  optimizeDeps: {
    include: [
      "vite-plugin-node-polyfills/shims/buffer",
      "vite-plugin-node-polyfills/shims/global",
      "vite-plugin-node-polyfills/shims/process",
    ],
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    exclude: ["smoke/**", "node_modules/**", "dist/**"],
  },
}));
