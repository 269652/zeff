/* eslint-disable @typescript-eslint/no-require-imports -- loaded by next.config.ts with require(), only when asked for */
/**
 * What a production build (webpack) spends its time on — for whoever makes the build faster (docs/plugins/performance.md, "Compiling
 * (`next build`, Webpack)"). next.config.ts adds it to each compiler when ZEFF_BUILD_PROFILE=1:
 *   [build-profile] server: 7465 modules (7454 from the cache, 0 built) · make 83 s · seal 9 s · … · resolves: 4 % real (…)
 * and webpack's cache says what it restored, found invalid and wrote (its log, "webpack.cache"). ZEFF_BUILD_CPU_PROFILE=<folder>: the
 * CPU profile of each compiler's make step besides (<compiler>-make.cpuprofile — Chrome's DevTools open it).
 * A file of its own, not part of next.config.ts: webpack's cache is keyed by next.config.ts's text — every edit there is a cold build,
 * edits here are not.
 */
const fs = require("node:fs");
const path = require("node:path");

/** @param {any} webpackConfig @param {{ isServer: boolean; nextRuntime?: string }} context */
function addBuildProfile(webpackConfig, { isServer, nextRuntime }) {
  const name = !isServer ? "client" : nextRuntime === "edge" ? "edge-server" : "server";
  const cpuDir = process.env.ZEFF_BUILD_CPU_PROFILE;
  const plugin = {
    /** @param {any} compiler */
    apply(compiler) {
      /** @type {Record<string, number>} */
      const at = {};
      let built = 0;
      let cached = 0;
      let modules = 0;
      /** @type {import("node:inspector").Session | null} */
      let session = null;
      /** @type {string[]} */
      let resolves = [];
      const mark = (/** @type {string} */ k) => () => {
        at[k] = Date.now();
      };
      compiler.hooks.compile.tap("zeff-build-profile", mark("compile"));
      compiler.hooks.make.tap("zeff-build-profile", () => {
        at.make = Date.now();
        if (!cpuDir) return;
        const { Session } = require("node:inspector");
        session = new Session();
        session.connect();
        session.post("Profiler.enable");
        session.post("Profiler.start");
      });
      compiler.hooks.finishMake.tap("zeff-build-profile", () => {
        at.made = Date.now();
        const s = session;
        session = null;
        s?.post("Profiler.stop", (err, res) => {
          if (!err && res?.profile && cpuDir) fs.writeFileSync(path.join(cpuDir, `${name}-make.cpuprofile`), JSON.stringify(res.profile));
          s.disconnect();
        });
      });
      compiler.hooks.thisCompilation.tap("zeff-build-profile", (/** @type {any} */ compilation) => {
        compilation.hooks.buildModule.tap("zeff-build-profile", () => void built++);
        compilation.hooks.stillValidModule.tap("zeff-build-profile", () => void cached++);
        compilation.hooks.seal.tap("zeff-build-profile", mark("seal"));
        compilation.hooks.afterSeal.tap("zeff-build-profile", () => {
          at.sealed = Date.now();
          modules = compilation.modules.size;
          // (webpack's ResolverCachePlugin says how many of the imports were resolved again and how many came from its cache)
          const log = compilation.logging?.get("webpack.ResolverCachePlugin") ?? [];
          resolves = log.flatMap((/** @type {any} */ e) => (e.args ? [e.args.join(" ")] : []));
        });
      });
      compiler.hooks.afterEmit.tap("zeff-build-profile", mark("emitted"));
      compiler.hooks.done.tap("zeff-build-profile", () => {
        const s = (/** @type {string} */ a, /** @type {string} */ b) => (at[a] && at[b] ? `${((at[b] - at[a]) / 1000).toFixed(1)} s` : "?");
        console.log(
          `[build-profile] ${name}: ${modules} modules (${cached} from the cache, ${built} built) · before make ${s("compile", "make")} · make ${s("make", "made")} · until seal ${s("made", "seal")} · seal ${s("seal", "sealed")} · emit ${s("sealed", "emitted")} · total ${s("compile", "emitted")}${resolves.length ? ` · resolves: ${resolves.join("; ")}` : ""}`,
        );
      });
    },
  };
  (webpackConfig.plugins ??= []).push(plugin);
  webpackConfig.infrastructureLogging = { level: "info", debug: /webpack\.cache/ };
  return webpackConfig;
}

module.exports = { addBuildProfile };
