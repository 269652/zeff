/**
 * A plugin's texts moved out of Zeff's language bundles into the plugin's own locale files (zeff-plugin.json → contributes.locales):
 * the texts its packages draw (views, blocks, page titles) and its setup steps say (contributes.setupSteps) are written to
 * <plugin>/i18n/<lang>.json with their translations — the language pack's, else the one the plugin has already (its own texts, in no
 * pack, are kept: only a text nothing draws any more goes); the ones
 * Zeff itself no longer uses anywhere else are taken out of the language packs (the plugin's repository: plugins/lang-<lang>/bundle.json).
 *
 *   npx tsx scripts/i18n-extract-plugin.mts <plugin folder> [--keep]     (--keep: Zeff's bundles stay as they are)
 *
 * Example: npx tsx scripts/i18n-extract-plugin.mts ../zeff-plugins/plugins/learn
 */
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(process.argv[2] ?? "");
const keep = process.argv.includes("--keep");
const manifestFile = path.join(dir, "zeff-plugin.json");
if (!fs.existsSync(manifestFile)) throw new Error(`No zeff-plugin.json in ${dir}.`);

// (Zeff's own texts: those stay in Zeff's bundles)
const { collectKeys } = await import("../src/lib/i18n/collect");
const { templateWords } = await import("../src/plugins/workspace/view-template");

type Pkg = { items?: { title?: string; schema?: { views?: { template?: string }[] }; content?: unknown }[]; blocks?: { def?: { template?: string; title?: string; description?: string } }[] };
const templates = (pkg: Pkg): string[] => [...(pkg.items ?? []).flatMap((i) => [...(i.schema?.views ?? []).map((v) => v.template ?? ""), i.title ?? ""]), ...(pkg.blocks ?? []).map((b) => b.def?.template ?? "")].filter(Boolean);

const packages = fs.readdirSync(dir).filter((f) => f.endsWith(".package.json"));
const words = new Set<string>();
for (const f of packages) for (const src of templates(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Pkg)) for (const k of templateWords(src)) words.add(k);

const zeff = collectKeys();
type Step = { label?: string; intro?: string; next?: { label?: string } };
type Probe = { label?: string; fix?: string };
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { contributes?: { locales?: Record<string, string>; setupSteps?: Step[]; probes?: Probe[] } };
// (a setup step's label, its intro and its way on: the plugin's texts too — lib/setup/steps.ts says them in your language)
for (const st of manifest.contributes?.setupSteps ?? []) for (const k of [st.label, st.intro, st.next?.label]) if (k) words.add(k);
// (a probe's label and its fix: rsi/probes.ts says them in your language, on the problem a failing probe records)
for (const p of manifest.contributes?.probes ?? []) for (const k of [p.label, p.fix]) if (k) words.add(k);
manifest.contributes ??= {};
manifest.contributes.locales ??= {};
for (const lang of ["de", "es"]) {
  // (the language pack beside the plugin in its repository: <repo>/plugins/lang-<lang>)
  const bundleFile = path.resolve(dir, "..", `lang-${lang}`, "bundle.json");
  const raw = fs.readFileSync(bundleFile, "utf8");
  const bundle = JSON.parse(raw) as Record<string, string>;
  const rel = `i18n/${lang}.json`;
  const ownFile = path.join(dir, rel);
  const own = fs.existsSync(ownFile) ? (JSON.parse(fs.readFileSync(ownFile, "utf8")) as Record<string, string>) : {};
  const out: Record<string, string> = {};
  for (const k of [...words].sort()) if (bundle[k] || own[k]) out[k] = bundle[k] || own[k];
  fs.mkdirSync(path.join(dir, "i18n"), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), `${JSON.stringify(out, null, 2)}\n`);
  manifest.contributes.locales[lang] = rel;
  const gone = Object.keys(out).filter((k) => bundle[k] && !zeff.has(k));
  if (!keep) {
    for (const k of gone) delete bundle[k];
    const nl = raw.includes("\r\n") ? "\r\n" : "\n";
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2).replace(/\n/g, nl) + (raw.endsWith(nl) ? nl : ""));
  }
  console.log(`${lang}: ${Object.keys(out).length} texts into ${rel}; ${keep ? "kept" : "taken out of"} Zeff's bundle: ${gone.length} (the rest Zeff uses itself)`);
}
fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
