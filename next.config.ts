import fs from "node:fs";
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
          path: /\/src\/(kernel\/|lib\/mods\/|proxy\.ts$|middleware\.ts$|instrumentation)/,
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
// A mounted integration is often a link to a checkout of its own (integrations/booking → ../Zeff-booking): webpack sees it by
// that real path, which has neither "src" nor "integrations" in it — so each mount's real folder is named here as well.
// (A pattern, not the path string: Windows paths reach webpack as "c:\…" or "C:\…", with either slash.)
const mountedIntegrationDirs = (): RegExp[] => {
  const dir = path.join(process.cwd(), "integrations");
  try {
    return fs.readdirSync(dir).flatMap((name) => {
      try {
        const parts = fs.realpathSync.native(path.join(dir, name)).split(/[\\/]+/);
        const escaped = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        return [new RegExp(`^${escaped.join("[\\\\/]")}[\\\\/]`, "i")];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
};
const narrowestTurbopackRoot = (): string => {
  const fallback = os.homedir().split("\\").join("/");
  try {
    const roots = [fs.realpathSync.native(process.cwd())];
    const integrations = path.join(process.cwd(), "integrations");
    for (const name of fs.readdirSync(integrations)) {
      if (name.startsWith(".")) continue;
      const mount = path.join(integrations, name);
      if (fs.statSync(mount).isDirectory()) roots.push(fs.realpathSync.native(mount));
    }

    let root = roots[0];
    for (const candidate of roots.slice(1)) {
      if (path.parse(root).root.toLowerCase() !== path.parse(candidate).root.toLowerCase()) return fallback;
      for (;;) {
        const relative = path.relative(root, candidate);
        if (relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))) break;
        const parent = path.dirname(root);
        if (parent === root) return fallback;
        root = parent;
      }
    }
    return root.split(path.sep).join("/");
  } catch {
    return fallback;
  }
};
const eagerServerImports: NextJsWebpackConfig = (webpackConfig, { dev, isServer }) => {
  if (dev || !isServer) return webpackConfig;
  webpackConfig.module ??= {};
  webpackConfig.module.rules ??= [];
  webpackConfig.module.rules.push({
    test: /\.[cm]?[jt]sx?$/,
    include: [/[\\/]src[\\/]/, /[\\/]integrations[\\/]/, ...mountedIntegrationDirs()],
    exclude: /[\\/]node_modules[\\/]/,
    parser: { dynamicImportMode: "eager" },
  });
  return webpackConfig;
};
// Next's file tracer (the .nft.json beside every server entry: the files it reads at run time — for `output: "standalone"`, which
// Zeff doesn't use) reads Zeff's own sources for paths. `path.join(process.cwd(), dir, file)` is, to it, "any file two folders
// down from the checkout": a search of the whole folder — the worktrees under .claude/, data/, every .next*: 150 000+ files on a
// developer's machine; on Windows, where the tracing root is the home folder (it follows turbopack.root below), a path under the
// temp or home folder is a search of AppData\Local, Desktop, Downloads and Pictures as well — and every file found is then noted
// on every module that reaches that line, thousands of them. That step
// (between "modules built" and "seal"), not the chunk graph, was the build that ran out of memory and never finished here, and
// most of the 3+ GB peak of a clean checkout. `outputFileTracingExcludes` doesn't reach this plugin in a webpack build (Next
// hands it `traceIgnores: []`), so it is told here: ignore every path with a "*" in it — which is exactly the searches the tracer
// makes up (no file is named so); a file the code names outright is traced as before.
// And none of what it writes is read: the .nft.json files are for `output: "standalone"` and hosting platforms, `next start` (the
// live server and the release) never opens them. After the compile Next traced every server chunk once more (collect-build-traces:
// all of .next/server parsed again for its requires — 40 to 80 s of every build, the longest step after the compile). So the tracer
// follows nothing ("**": each .nft.json lists only its chunks — the files stay, Next renames the proxy's at the end), and that step
// gets no chunks to read. ZEFF_BUILD_TRACES=1: full traces again (only the searches off).
type Tracer = { traceIgnores?: unknown; buildTraceContext?: { chunksTrace?: { action?: { input?: string[] } } } };
const noTraceSearches: NextJsWebpackConfig = (webpackConfig, { dev, isServer, nextRuntime }) => {
  if (dev || !isServer || nextRuntime !== "nodejs") return webpackConfig;
  const plugins: unknown[] = webpackConfig.plugins ?? [];
  const tracer = plugins.find((p) => (p as object | null)?.constructor?.name === "TraceEntryPointsPlugin") as Tracer | undefined;
  if (!tracer || !Array.isArray(tracer.traceIgnores)) {
    console.warn("[build] Next's file tracer wasn't found in the webpack config: it is not switched off (next.config.ts, noTraceSearches) — the build may take far longer and need far more memory.");
    return webpackConfig;
  }
  if (process.env.ZEFF_BUILD_TRACES === "1") {
    tracer.traceIgnores.push("[*]");
    return webpackConfig;
  }
  tracer.traceIgnores.push("**");
  const noChunksToTrace = {
    apply(compiler: { hooks: { done: { tap: (name: string, fn: () => void) => void } } }) {
      compiler.hooks.done.tap("zeff-no-build-traces", () => {
        const action = tracer.buildTraceContext?.chunksTrace?.action;
        if (action) action.input = [];
      });
    },
  };
  plugins.push(noChunksToTrace);
  webpackConfig.plugins = plugins as typeof webpackConfig.plugins;
  return webpackConfig;
};
// For every import of the server's code Next asks whether it is a package to leave outside the bundle (handle-externals) — and to
// know, it RESOLVES the import again, up to four times (as ESM and CommonJS, from the file and from the checkout), outside webpack's
// cache: in a build from a warm cache that was most of the time left. Zeff's own imports — "@/…" (tsconfig paths → src/) and relative
// ones, from a file that isn't in node_modules — are always bundled (Next comes to the same answer, by resolving), so they get that
// answer at once. A package's imports, and every bare package name, still go to Next as before.
const ownImportsBundled: NextJsWebpackConfig = (webpackConfig, { dev, isServer, nextRuntime }) => {
  if (dev || !isServer || nextRuntime !== "nodejs" || !Array.isArray(webpackConfig.externals)) return webpackConfig;
  type Externals = (data: { context?: string; request?: string }, ...rest: unknown[]) => unknown;
  const own = (context: string, request: string) =>
    (request.startsWith("@/") || request.startsWith("./") || request.startsWith("../")) && !/[\\/]node_modules[\\/]/.test(context);
  webpackConfig.externals = webpackConfig.externals.map((ext: unknown) => {
    if (typeof ext !== "function") return ext;
    const next = ext as Externals;
    return (data: { context?: string; request?: string }, ...rest: unknown[]) =>
      own(data?.context ?? "", data?.request ?? "") ? Promise.resolve(undefined) : next(data, ...rest);
  });
  return webpackConfig;
};
// Server code isn't sent to a browser: not minified, and not merged into fewer modules (scope hoisting) — both of them seconds of
// every build's seal for bytes nobody downloads. (The browser's bundles stay minified.)
const plainServerOutput: NextJsWebpackConfig = (webpackConfig, { dev, isServer }) => {
  if (dev || !isServer) return webpackConfig;
  webpackConfig.optimization ??= {};
  webpackConfig.optimization.concatenateModules = false;
  // Which exports are used: worked out for the server's routes together, not per route. Per route, a module that 120 routes use
  // differently (the view language, 195 KB) was generated — and kept in the cache — once per combination: 496 times, 156 KB each
  // ("Serializing big strings" in every build). On the server an export one route doesn't use costs nothing: nobody downloads it.
  webpackConfig.optimization.usedExports = "global";
  return webpackConfig;
};
// ZEFF_BUILD_PROFILE=1: what each compiler spends its time on (scripts/build-profile.cjs — a file of its own: an edit here, in
// next.config.ts, makes webpack throw its whole cache away).
const buildProfile: NextJsWebpackConfig = (webpackConfig, context) =>
  process.env.ZEFF_BUILD_PROFILE === "1"
    ? createRequire(path.join(process.cwd(), "next.config.ts"))("./scripts/build-profile.cjs").addBuildProfile(webpackConfig, context)
    : webpackConfig;
const configFor = (modHooks: boolean): NextConfig => {
  const turbopackRules = modHooks ? { rules: { "*.ts": hookRule, "*.tsx": hookRule } } : {};
  if (modHooks) writeCatalog();

  const nextConfig: NextConfig = {
    // Turbopack's root: ZEFF_TURBOPACK_ROOT (the image build: /app); on Windows the common parent of the checkout and its linked
    // integrations (the smallest root that still resolves them); elsewhere Next's own guess.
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
              root: narrowestTurbopackRoot(),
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
    // ("next-server": the trace of Next's own server, next-server.js.nft.json — read by nothing here either, see noTraceSearches.)
    outputFileTracingExcludes: {
      ...(process.env.ZEFF_BUILD_TRACES === "1" ? {} : { "next-server": ["**/*"] }),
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
    webpack: (webpackConfig, context) => {
      const steps = [eagerServerImports, noTraceSearches, ownImportsBundled, plainServerOutput, buildProfile];
      const base = steps.reduce((c, step) => step(c, context), webpackConfig);
      return modHooks ? webpackForMods(base, context) : base;
    },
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
      // (plainServerOutput above: the server's code is not minified either)
      serverMinification: false,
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
