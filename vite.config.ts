import { defineConfig, lazyPlugins } from "vite-plus";
import { VitePWA } from "vite-plugin-pwa";

// Every asset path is relative so the app runs from any sub-path
// (SPEC §1, §11). The service worker caches only the app shell — market
// data lives in IndexedDB, so Twelve Data responses are never cached.
export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {},
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  // Test selection is explicit: the factory leaves a git worktree per task under
  // .worktrees/, each with its own copy of every *.test.ts. Without this the runner
  // collects ~54 files instead of 8 and reports the stale worktrees as failures.
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "spec/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.worktrees/**"],
  },
  base: "./",
  build: {
    target: "esnext",
    assetsDir: "assets",
  },
  server: {
    host: true,
    port: 5173,
  },
  plugins: lazyPlugins(() => [
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icons/apple-touch-icon-180x180.png", "icons/favicon.svg"],
      manifest: {
        name: "Orbis Folio Charts",
        short_name: "Orbis Folio",
        description: "Offline-capable portfolio allocation tracker",
        display: "standalone",
        orientation: "portrait",
        theme_color: "#070812",
        background_color: "#070812",
        start_url: "./",
        scope: "./",
        icons: [
          {
            src: "icons/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "icons/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "icons/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "icons/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        navigateFallback: "./index.html",
        // Never cache the quotes endpoint — the collection is the cache.
        navigateFallbackDenylist: [/^\/api/],
      },
    }),
  ]),
});
