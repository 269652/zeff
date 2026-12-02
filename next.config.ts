import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import type { NextConfig } from "next";
import type { NextJsWebpackConfig } from "next/dist/server/config-shared";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import { MOVED_PAGES } from "./src/lib/moved-pages";

// Mods (docs/mods.md): every exported function and component of src/ behind a named hook, put in by a build loader — the sources stay
// as they are. In every build (`next build`: the release has them) and in `next dev`; ZEFF_MOD_HOOKS=0: never (Zeff exactly as written).
// Told by the phase Next hands the config — not by the command line: `next dev` runs its server in a process of its own
// (start-server.js) whose arguments don't say "dev", and that process is the one whose Turbopack loads the files.
const hooksFor = (phase: string): boolean =>
  process.env.ZEFF_MOD_HOOKS === "1" ||
  (process.env.ZEFF_MOD_HOOKS !== "0" &&
    (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_BUILD || process.argv.includes("build") || process.argv.includes("dev")));
let catalogWritten = false;
function writeCatalog(): void {
  if (catalogWritten) return;
  catalogWritten = true;
  try {
    // (the catalog of the hooks beside the build: what the Mods page and the AI list)
    createRequire(path.join(process.cwd(), "next.config.ts"))("./scripts/mods/catalog.cjs").writeCatalog(process.cwd());
  } catch (e) {
    console.warn("[mods] the catalog of hooks was not written:", e);
  }
}
// (No `as`: the file stays the TypeScript it was — `as: "*.ts"` would name it "x.ts.ts". Next's own files of a special meaning —
// proxy, middleware, instrumentation — and the mods' runtime are left out.)
const hookRule = {
  condition: {
    all: [
      { not: "foreign" as const },
      { path: /\/src\// },
      {
        not: {
          path: /\/src\/(lib\/mods\/|proxy\.ts$|middleware\.ts$|instrumentation)/,
        },
      },
      // (Only files the loader would hook — an exported function or const, not "use server" / "use cache", which analyze.cjs leaves
      // out: the others aren't handed to it at all, a loader call less each, in every layer.)
      { content: /\bexport\s+(default\s+)?(async\s+)?function\b|\bexport\s+const\b/ },
      { not: { content: /^\s*(\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use (server|cache)["']/ } },
    ],
  },
  loaders: [{ loader: path.resolve("scripts/mods/hook-loader.cjs"), options: {} }],
};
const webpackForMods: NextJsWebpackConfig = (webpackConfig) => {
  webpackConfig.module ??= {};
  webpackConfig.module.rules ??= [];
  webpackConfig.module.rules.push({
    test: /\.[cm]?[jt]sx?$/,
    include: /[\\/]src[\\/]/,
    enforce: "pre",
    use: path.resolve("scripts/mods/hook-loader.cjs"),
  });
  return webpackConfig;
};
// Webpack made one chunk group per `await import()` — over 3 500 in src/, each carrying everything it
// reaches, most of it shared with the page that imports it: the chunk graph grew quadratically and the
// production build ran out of memory (16+ GB). On the server a split buys nothing (all chunks sit in the
// same folder and load with require), so Zeff's own server modules are parsed with dynamicImportMode
// "eager": no chunk groups, and the module still runs when its `await import()` line runs — the same
// effect turbopackServerSideNestedAsyncChunking has in dev. The browser keeps its code splitting.
// The rule knows Zeff's own modules by a path segment, not by path.resolve: on Windows webpack hands
// it the real path (a junction is stepped through — OneDrive moves "Documents" that way, and the
// worktrees' node_modules are junctions) while path.resolve gives the logical one; a string include
// then matches nothing, silently, and the chunk explosion comes back on exactly the machines the rule
// was written for. Same shape as webpackForMods' include above, plus node_modules kept out.
const eagerServerImports: NextJsWebpackConfig = (webpackConfig, { dev, isServer }) => {
  if (dev || !isServer) return webpackConfig;
  webpackConfig.module ??= {};
  webpackConfig.module.rules ??= [];
  webpackConfig.module.rules.push({
    test: /\.[cm]?[jt]sx?$/,
    include: [/[\\/]src[\\/]/, /[\\/]integrations[\\/]/],
    exclude: /[\\/]node_modules[\\/]/,
    parser: { dynamicImportMode: "eager" },
  });
  return webpackConfig;
};
const configFor = (modHooks: boolean): NextConfig => {
  const turbopackRules = modHooks ? { rules: { "*.ts": hookRule, "*.tsx": hookRule } } : {};
  if (modHooks) writeCatalog();

  const nextConfig: NextConfig = {
    // Turbopack's root: ZEFF_TURBOPACK_ROOT (the image build: /app); on Windows the user's home folder (above the checkout and its
    // worktrees, whose node_modules are junctions — forward slashes, as it always was written); elsewhere Next's own guess.
    ...(process.env.ZEFF_TURBOPACK_ROOT
      ? {
          turbopack: {
            root: process.env.ZEFF_TURBOPACK_ROOT,
            ...turbopackRules,
          },
        }
      : process.platform === "win32"
        ? {
            turbopack: {
              root: os.homedir().split("\\").join("/"),
              ...turbopackRules,
            },
          }
        : modHooks
          ? { turbopack: turbopackRules }
          : {}),
    // `npm run deploy` builds into a side folder (ZEFF_DIST_DIR=.next-build) while prod keeps
    // serving .next, and swaps the two just before the restart (scripts/swap-dist.mjs). Everything
    // else — next start, next dev (.next/dev), a plain next build — uses .next.
    ...(process.env.ZEFF_DIST_DIR ? { distDir: process.env.ZEFF_DIST_DIR } : {}),
    // A deploy without its checks (`npm run deploy:sync`, --skip-checks) skips the build's own type check too — the longest part of it.
    ...(process.env.ZEFF_SKIP_TYPECHECK === "1" ? { typescript: { ignoreBuildErrors: true } } : {}),
    // The launcher's dev mode runs `next dev` behind https://zeff: those origins may load dev assets and the HMR socket
    // (ZEFF_DEV_ORIGINS = the launcher's host names, comma separated) — and the phone through `tailscale serve` (<machine>.<tailnet>.ts.net,
    // reachable from the own tailnet only). Ignored by `next start`.
    ...(process.env.ZEFF_DEV_ORIGINS
      ? {
          allowedDevOrigins: [...process.env.ZEFF_DEV_ORIGINS.split(","), "127.0.0.1", "**.ts.net"],
        }
      : {}),
    // `data/` holds only local runtime state (the SQLite DB + WAL, and the Chrono
    // Chrome profile). None of it is a build dependency, and some files are held
    // open by another process (the dev server has the DB open; a running Chrono
    // Chrome exclusively locks its `Cookies`), which makes output file tracing
    // fail with "os error 32 (file in use)". Keep the whole folder out of the trace. The same for what is big and no part of
    // the app: the launcher and its release packages (dist/ — a trace reading a 380 MB zip ran out of system resources, os
    // error 1450), the worktrees (.claude/), the knowledge server's data, the build before the last.
    outputFileTracingExcludes: {
      "/": ["data/**", "data/**/*", "dist/**", ".claude/**", "knowledge/data/**", ".next-old/**"],
      "/**": ["data/**", "data/**/*", "dist/**", ".claude/**", "knowledge/data/**", ".next-old/**"],
    },
    // Libraries the server loads from node_modules as they are, not bundled: big, server-side, plain Node packages. Bundled, each of
    // them was compiled again for every server layer (the instrumentation, the pages, the API routes) — a quarter of the server's
    // ~2 250 modules (zod, drizzle, the mail libraries …), for nothing. The browser's bundles are untouched.
    serverExternalPackages: ["drizzle-orm", "zod", "imapflow", "mailparser", "nodemailer", "htmlparser2", "domutils", "css-select", "quickjs-emscripten-core", "@jitl/quickjs-wasmfile-release-sync", "esbuild"],
    // Keep Webpack's own build worker enabled: a custom webpack callback disables it in Next.js and makes
    // every compiler layer accumulate in the main process (experimental.webpackBuildWorker below turns it
    // back on). The callback is always there now — eagerServerImports for every build, the mods' hook
    // loader on top of it for a full build.
    webpack: modHooks
      ? (webpackConfig, context) => webpackForMods(eagerServerImports(webpackConfig, context), context)
      : eagerServerImports,
    // Pages that moved: plain HTTP redirects (src/lib/moved-pages.ts — the proxy does the same under an account's prefix).
    redirects() {
      return Promise.resolve(MOVED_PAGES);
    },
    experimental: {
      // Low-memory machines should compile pages and server layers one at a time.
      // This avoids several Next.js workers competing for the same limited RAM.
      cpus: 1,
      workerThreads: false,
      webpackBuildWorker: true,
      // Next's own memory savers for the webpack build (shares repeated strings instead of keeping a copy
      // per module). Low risk, costs a little compile time.
      webpackMemoryOptimizations: true,
      parallelServerCompiles: false,
      parallelServerBuildTraces: false,
      // Reuse a build cache when the same checkout is built again. A production
      // build is then much lighter for releases and local rebuilds.
      turbopackFileSystemCacheForBuild: true,
      // Context items upload files (screenshots, documents) with their form — up to 20 MB each.
      serverActions: { bodySizeLimit: "50mb" },
      // A request under an account's prefix is passed on by the proxy (src/proxy.ts rewrites it): Next gives such a pass 30 s, then
      // hangs up — a long action (a booking export filling a week in the browser: minutes) went on and succeeded, and its page got
      // "an unexpected response". 30 minutes, as long as anything here takes.
      proxyTimeout: 30 * 60_000,
      // The server code has thousands of `await import()`. Without this every one of them is a chunk group with everything it
      // reaches, even what the page loading it already has: the dev server built and wrote the same modules dozens of times over
      // (1.4 GB of server chunks for eight pages, ~50 copies of each module for the instrumentation alone). With it, an import
      // carries only what isn't loaded already: 229 MB, pages compile in a half to a quarter of the time (scripts/perf-dev.mjs).
      turbopackServerSideNestedAsyncChunking: true,
    },
  };

  return nextConfig;
};

const config = (phase: string): NextConfig => configFor(hooksFor(phase));
export default config;
