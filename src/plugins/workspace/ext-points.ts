/**
 * The stored forms of extension points (docs/kernel-contract.md, stage 0 of docs/zeff-kernel.md): what a built-in plugin brings to an
 * extension point in TypeScript, an external plugin declares in its manifest, and this file hands to the point through a provider,
 * read again on every look. So a plugin switched on, off or updated is there, gone or changed without a restart, and safe mode (the
 * registry then says every plugin is off) leaves nothing behind.
 *
 * - `formulaFunctions`: a formula of its own, no code. Its arguments are read as prop("name").
 * - `metrics`: a Kennzahl a plugin function gives. Its last answer is shown and asked for again in the background once it is older than
 *   `everyMinutes` (a Kennzahl is read in the middle of a formula, so it never waits for a container).
 * - `rowBadges`: badges a plugin function gives for the rows its sources brought.
 * - `tabMenus`: the entries of a tab's menu, from a plugin function.
 * - `widgets`: a list, figures or one figure from a plugin function; its buttons run another (the answers made safe: widgetDataFrom).
 * - `pageNav`: entries under pages in the Workspace tree, from a plugin function.
 * - `reviewSources` / `reviewLinks`: what waits for your word in the review queue — listed, decided and counted by plugin functions.
 *
 * Functions run as every plugin function does (plugin-fn.ts): through the Notebook plugin, with what the user granted them. Server only.
 */
import { docGeneratorsPoint, docsFromSource } from "@/plugins/documents/generators";
import fs from "node:fs";
import path from "node:path";
import { currentAccountId } from "@/db/accounts";
import { dbMemo } from "@/kernel/storage/memo";
import { getLanguage } from "@/lib/i18n/server";
import { builtinLambdasPoint } from "./lambdas/store";
import { enabledPlugins, type ExtPlugin } from "@/lib/ext/registry";
import { isInstalled } from "@/plugins/state";
import type { Contributor } from "@/lib/plugin-kit/extension-point";
import { tabMenus } from "@/plugins/tab-menus-point";
import type { TabMenuItem } from "@/plugins/tab-menus-shared";
import type { BadgePart, BadgeTone } from "./badge-shared";
import { evalFormula, isBuiltInFormulaName, type FormulaValue } from "./formula";
import { workspaceFormulaFunctions, type FormulaFunction } from "./formula-point";
import { workspaceMetrics, type MetricProvider } from "./metric-point";
import { runPluginFunction } from "./plugin-fn";
import { rowBadgeSources } from "./row-badge-point";
import { pageNavProviders, type PageNav } from "./app-nav-point";
import { extAppViews } from "./app-views";
import type { DataType } from "./model";
import { workspaceWidgets, type WidgetData, type WidgetItem, type WidgetTile, type WorkspaceWidget } from "./widget-point";
import { correlationSeries, type Series, type SeriesProvider } from "@/lib/series/series-point";
import { reviewLinks, reviewSources, type ReviewEntry, type ReviewLink, type ReviewSource } from "@/lib/review/point";

const who = (p: ExtPlugin): Contributor => `ext:${p.id}`;
const str = (v: unknown, max = 200) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").slice(0, max);

// ---------------------------------------------------------------------------
// Formula functions: a formula, no code
// ---------------------------------------------------------------------------

/** A declared formula function as the formula language calls it: its arguments bound by name, its formula worked out. */
export function storedFormulaFunction(d: { name: string; args: string[]; value: string; what: string; unit?: string }): FormulaFunction {
  return {
    name: d.name,
    signature: `${d.name}(${d.args.join(", ")})`,
    what: d.what,
    ...(d.unit ? { unit: d.unit } : {}),
    call: (args: FormulaValue[]) => {
      const byName = new Map(d.args.map((a, i) => [a, args[i] ?? null] as const));
      const r = evalFormula(d.value, { prop: (n) => (byName.has(n) ? byName.get(n) : null) });
      if ("error" in r) throw new Error(`${d.name}: ${r.error}`);
      return r.value;
    },
  };
}

workspaceFormulaFunctions.provide("ext:formulaFunctions", () =>
  enabledPlugins().flatMap((p) => {
    const fns = p.manifest.contributes.formulaFunctions.filter((f) => !isBuiltInFormulaName(f.name)).map(storedFormulaFunction);
    return fns.length ? [{ plugin: who(p), impl: fns }] : [];
  }),
);

// ---------------------------------------------------------------------------
// Kennzahlen: a function's last answer, asked again in the background
// ---------------------------------------------------------------------------

type Kept = { at: number; value: number | null; asking: boolean; error?: string };
const kept: Map<string, Kept> = ((globalThis as { __zeffExtMetrics?: Map<string, Kept> }).__zeffExtMetrics ??= new Map());

/** The number a plugin's metric shows now; when its answer is older than `everyMinutes` (or there is none), it is asked again. */
export function storedMetricValue(plugin: string, m: { id: string; function?: string; lambda?: string; args?: Record<string, string | number | boolean>; everyMinutes: number }, now = Date.now()): number | null {
  const key = `${currentAccountId()}|${plugin}|${m.id}`;
  const k = kept.get(key) ?? { at: 0, value: null, asking: false };
  kept.set(key, k);
  if (!k.asking && now - k.at >= m.everyMinutes * 60_000) {
    k.asking = true;
    void (m.lambda ? import("./mcp-plugin-tools").then((x) => x.runOwnLambda(plugin, m.lambda!, { ...(m.args ?? {}) })) : runPluginFunction(plugin, m.function!, {}))
      .then((v) => {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        k.value = Number.isFinite(n) ? n : null;
        k.error = Number.isFinite(n) ? undefined : "the function gave no number";
      })
      .catch((e) => {
        k.error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        k.at = Date.now();
        k.asking = false;
      });
  }
  return k.value;
}

// ---------------------------------------------------------------------------
// Formulas of a contact or a circle: a snapshot a lambda keeps
// ---------------------------------------------------------------------------

type Snapshot = { total: number; byId: Record<string, number>; byName: Record<string, number> };
type KeptSnapshot = { at: number; value: Snapshot | null; asking: boolean };
const snapshots: Map<string, KeptSnapshot> = ((globalThis as { __zeffExtSnapshots?: Map<string, KeptSnapshot> }).__zeffExtSnapshots ??= new Map());

/** The snapshot a person formula reads: the last answer of its lambda, asked again in the background when older than everyMinutes. */
export function storedSnapshot(plugin: string, f: { name: string; lambda: string; args?: Record<string, string | number | boolean>; everyMinutes: number }, now = Date.now()): Snapshot | null {
  const key = `${currentAccountId()}|${plugin}|${f.name}`;
  const k = snapshots.get(key) ?? { at: 0, value: null, asking: false };
  snapshots.set(key, k);
  if (!k.asking && now - k.at >= f.everyMinutes * 60_000) {
    k.asking = true;
    void import("./mcp-plugin-tools")
      .then((x) => x.runOwnLambda(plugin, f.lambda, { ...(f.args ?? {}) }))
      .then((v) => {
        const o = obj(v);
        const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
        const map = (m: unknown) => Object.fromEntries(Object.entries(obj(m) ?? {}).map(([a, b]) => [a, num(b)]));
        k.value = o ? { total: num(o.total), byId: map(o.byId), byName: map(o.byName) } : null;
      })
      .catch(() => undefined)
      .finally(() => {
        k.at = Date.now();
        k.asking = false;
      });
  }
  return k.value;
}

/** A person formula as the formula language calls it: a contact one number, a circle one per contact who has any, nothing the total. */
export function personFormulaFunction(plugin: string, d: { name: string; aliases: string[]; unit: string; what: string; lambda: string; args: Record<string, string | number | boolean>; everyMinutes: number }): FormulaFunction {
  return {
    name: d.name,
    aliases: d.aliases,
    ...(d.unit ? { unit: d.unit } : {}),
    signature: `${d.name}(@Person | @Kreis)`,
    what: d.what,
    call: (args: FormulaValue[]) => {
      const snap = storedSnapshot(plugin, d);
      const round = (n: number) => Math.round(n * 100) / 100;
      if (!snap) return null;
      if (!args.length || args[0] === null) return round(snap.total);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { needPeople } = require("@/plugins/people/formulas") as typeof import("@/plugins/people/formulas");
      const who = needPeople(args[0], d.name);
      const amount = (p: { id: number; name: string; aliases: string[] }) => round((snap.byId[String(p.id)] ?? 0) + [p.name, ...p.aliases].reduce((s, n) => s + (snap.byName[n.toLowerCase()] ?? 0), 0));
      if (!who.group) return amount(who.people[0]);
      return who.people.map(amount).filter((x) => x !== 0);
    },
  };
}

type KeptDocs = { at: number; value: unknown[]; asking: boolean };
const keptDocs: Map<string, KeptDocs> = ((globalThis as { __zeffExtKnowledgeDocs?: Map<string, KeptDocs> }).__zeffExtKnowledgeDocs ??= new Map());

/** The pages the plugins give the knowledge server: each lambda's last answer, asked again in the background once older than everyMinutes. */
export function pluginKnowledgeDocs(now = Date.now()): unknown[] {
  const installed = (id: string) => isInstalled(id as never);
  return enabledPlugins().flatMap((p) =>
    p.manifest.contributes.knowledgeDocs.flatMap((d) => {
      if (d.replaces && installed(d.replaces)) return [];
      const key = `${currentAccountId()}|${p.id}|${d.id}`;
      const k = keptDocs.get(key) ?? { at: 0, value: [], asking: false };
      keptDocs.set(key, k);
      if (!k.asking && now - k.at >= d.everyMinutes * 60_000) {
        k.asking = true;
        void import("./mcp-plugin-tools")
          .then((x) => x.runOwnLambda(p.id, d.lambda, { ...d.args }))
          .then((v) => {
            const list = Array.isArray(v) ? v : Array.isArray((v as { docs?: unknown })?.docs) ? (v as { docs: unknown[] }).docs : [];
            k.value = list;
          })
          .catch(() => undefined)
          .finally(() => {
            k.at = Date.now();
            k.asking = false;
          });
      }
      return k.value;
    }),
  );
}

workspaceFormulaFunctions.provide("ext:personFormulas", () =>
  enabledPlugins().flatMap((p) => {
    const fns = p.manifest.contributes.personFormulas.filter((f) => !isBuiltInFormulaName(f.name)).map((f) => personFormulaFunction(p.id, f));
    return fns.length ? [{ plugin: who(p), impl: fns }] : [];
  }),
);

workspaceMetrics.provide("ext:metrics", () =>
  enabledPlugins().flatMap((p) => {
    // (a port's Kennzahl of the built-in's name: not there while the built-in is — its own counts then. Imported, not require()d: in
    // the bundle a require() of it gave a module without its functions, and every Kennzahl read failed)
    const installed = (id: string) => isInstalled(id as never);
    const list = p.manifest.contributes.metrics.map((m): MetricProvider => ({ label: m.label, unit: m.unit, what: m.what || p.manifest.name, read: () => storedMetricValue(p.id, m), ...(m.replaces ? { available: () => !installed(m.replaces!) } : {}) }));
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);

// ---------------------------------------------------------------------------
// Row badges and tab menus: a function's answer
// ---------------------------------------------------------------------------

const TONES: BadgeTone[] = ["important", "unread", "activity", "messages"];

/** A badge function's answer ({ "film:12": [{ label, tone?, count? }] }) as the tree's badges, only for refs with this prefix. */
export function badgesFrom(prefix: string, v: unknown): Map<string, BadgePart[]> {
  const out = new Map<string, BadgePart[]>();
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [ref, parts] of Object.entries(v as Record<string, unknown>)) {
    if (!ref.startsWith(prefix) || !Array.isArray(parts)) continue;
    const list = parts.slice(0, 10).flatMap((x): BadgePart[] => {
      const o = x && typeof x === "object" ? (x as Record<string, unknown>) : null;
      const label = str(o?.label, 80);
      if (!o || !label) return [];
      const tone = TONES.includes(o.tone as BadgeTone) ? (o.tone as BadgeTone) : "activity";
      const count = typeof o.count === "number" && o.count > 0 ? Math.min(999, Math.floor(o.count)) : 1;
      return [{ label, tone, count, ...(o.todo === true ? { todo: true } : {}) }];
    });
    if (list.length) out.set(ref.slice(0, 200), list);
  }
  return out;
}

rowBadgeSources.provide("ext:rowBadges", () =>
  enabledPlugins().flatMap((p) => {
    const list = p.manifest.contributes.rowBadges.map((b) => ({ prefix: b.prefix, badges: async () => badgesFrom(b.prefix, await runPart(p.id, { function: b.function, lambda: b.lambda }, {})) }));
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);

/** A menu function's answer as a tab's entries: only addresses inside Zeff. */
export function menuFrom(v: unknown): TabMenuItem[] {
  return (Array.isArray(v) ? v : []).slice(0, 50).flatMap((x): TabMenuItem[] => {
    const o = x && typeof x === "object" ? (x as Record<string, unknown>) : null;
    const href = str(o?.href, 300);
    const label = str(o?.label, 80);
    if (!o || !label || !/^\/(?!\/)/.test(href)) return [];
    return [{ href, label, ...(str(o.hint) ? { hint: str(o.hint) } : {}) }];
  });
}

// Documents a plugin provides to a todo's plan (contributes.docGenerators): the newest its sync stored under its source — the payslips, say.
docGeneratorsPoint.provide("ext:docGenerators", () =>
  enabledPlugins().flatMap((p) => {
    const list = p.manifest.contributes.docGenerators ?? [];
    return list.length
      ? [
          {
            plugin: who(p),
            impl: list.map((g) => ({
              id: g.id,
              label: () => g.label,
              describe: () => g.describe,
              // (with its sync flow: offered before it ever ran — it fetches them when asked)
              available: () => !!g.flow || docsFromSource(g.documents.source, 1).length > 0,
              generate: async () => {
                if (g.flow) {
                  const { runFlow } = await import("./flows/engine");
                  const r = await runFlow(g.flow, {});
                  const out = (r.output ?? {}) as { ok?: boolean; message?: string };
                  // (it couldn't fetch — not signed in: what was taken before still serves; none: say why)
                  if ((r.error || out.ok === false) && !docsFromSource(g.documents.source, 1).length) throw new Error(out.message || r.error || `${g.label}: the sync didn't work.`);
                }
                return { existing: docsFromSource(g.documents.source, g.documents.newest) };
              },
            })),
          },
        ]
      : [];
  }),
);

// Lambdas (contributes.lambdas): the folder of an external plugin's lambdas, while it is on — lookups and functions without the Notebook.
builtinLambdasPoint.provide("ext:lambdas", () =>
  enabledPlugins().flatMap((p) => {
    const rel = p.manifest.contributes.lambdas;
    if (!rel) return [];
    const dir = path.resolve(p.dir, rel);
    return dir.startsWith(path.resolve(p.dir) + path.sep) ? [{ plugin: who(p), impl: { dir } }] : [];
  }),
);

// App views (contributes.appViews): a template of the view language for the databases of a type — read from the plugin's file.
extAppViews.provide("ext:appViews", () =>
  enabledPlugins().flatMap((p) => {
    // (a manifest read before appViews existed: none)
    const list = (p.manifest.contributes.appViews ?? []).flatMap((a) => {
      const file = path.resolve(p.dir, a.template);
      if (!file.startsWith(path.resolve(p.dir) + path.sep)) return [];
      try {
        return [{ id: `${p.id}.${a.id}`, plugin: p.id, dataType: a.dataType as DataType, label: a.label, icon: a.icon, template: fs.readFileSync(file, "utf8") }];
      } catch {
        return [];
      }
    });
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);

tabMenus.provide("ext:tabMenus", () =>
  enabledPlugins().flatMap((p) => p.manifest.contributes.tabMenus.map((m) => ({ plugin: who(p), impl: { tab: m.tab, items: async () => menuFrom(await runPluginFunction(p.id, m.function, {})) } }))),
);

// ---------------------------------------------------------------------------
// Widgets: a function gives the data, another runs the buttons
// ---------------------------------------------------------------------------

const TONE3 = ["good", "warn", "bad"] as const;
type Tone3 = (typeof TONE3)[number];
const tone3 = (v: unknown): { tone?: Tone3 } => (TONE3.includes(v as Tone3) ? { tone: v as Tone3 } : {});
/** A link a widget may have: inside Zeff, or a web address. */
const link = (v: unknown): { href?: string } => {
  const s = str(v, 500);
  return /^\/(?!\/)/.test(s) || /^https?:\/\//.test(s) ? { href: s } : {};
};
const inside = (v: unknown): { href?: string } => {
  const s = str(v, 500);
  return /^\/(?!\/)/.test(s) ? { href: s } : {};
};
const opt = (k: string, v: unknown, max = 200): Record<string, string> => (str(v, max) ? { [k]: str(v, max) } : {});
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const buttons = (v: unknown, extra: (b: Record<string, unknown>) => Record<string, unknown>) =>
  (Array.isArray(v) ? v : []).slice(0, 5).flatMap((a) => {
    const b = obj(a);
    return b && str(b.id, 60) && str(b.label, 60) ? [{ id: str(b.id, 60), label: str(b.label, 60), ...extra(b) }] : [];
  });

/** A row's tiny chart: a few bars (label, a number, a tone), its unit. */
function miniOf(v: unknown): { mini?: NonNullable<WidgetItem["mini"]> } {
  const m = obj(v);
  if (!m || !Array.isArray(m.bars)) return {};
  const bars = m.bars.slice(0, 12).flatMap((b) => {
    const o = obj(b);
    return o && typeof o.value === "number" && Number.isFinite(o.value) ? [{ label: str(o.label, 40), value: o.value, ...tone3(o.tone) }] : [];
  });
  return bars.length ? { mini: { bars, ...opt("unit", m.unit, 12) } } : {};
}

/** A widget function's answer as the Workspace draws widgets: a list, figures or one figure — anything else is said, not drawn. */
export function widgetDataFrom(v: unknown): WidgetData {
  const o = obj(v);
  if (o?.kind === "list" && Array.isArray(o.items)) {
    const items = o.items.slice(0, 100).flatMap((x): WidgetItem[] => {
      const i = obj(x);
      if (!i || !str(i.id) || !str(i.text)) return [];
      const actions = buttons(i.actions, (b) => opt("icon", b.icon, 8));
      return [
        {
          id: str(i.id),
          text: str(i.text, 300),
          ...opt("detail", i.detail, 500),
          ...opt("icon", i.icon, 8),
          ...opt("meta", i.meta, 40),
          ...opt("badge", i.badge, 40),
          ...link(i.href),
          ...tone3(i.tone),
          ...(typeof i.done === "boolean" ? { done: i.done } : {}),
          ...(i.wrap === true ? { wrap: true } : {}),
          ...(actions.length ? { actions } : {}),
          ...miniOf(i.mini),
        },
      ];
    });
    const footer = obj(o.footer);
    const footerHref = footer ? link(footer.href).href : undefined;
    return {
      kind: "list",
      items,
      ...opt("title", o.title, 80),
      ...opt("empty", o.empty),
      ...(typeof o.count === "number" ? { count: o.count } : {}),
      ...(typeof o.urgent === "number" ? { urgent: o.urgent } : {}),
      ...(footer && str(footer.text) && footerHref ? { footer: { text: str(footer.text, 80), href: footerHref } } : {}),
    };
  }
  if (o?.kind === "stats" && Array.isArray(o.tiles)) {
    const tiles = o.tiles.slice(0, 12).flatMap((x): WidgetTile[] => {
      const t = obj(x);
      if (!t || !str(t.label)) return [];
      const bar = obj(t.bar);
      return [{ label: str(t.label, 60), value: str(t.value, 40), ...opt("detail", t.detail), ...tone3(t.tone), ...link(t.href), ...(bar && typeof bar.value === "number" && typeof bar.max === "number" && bar.max > 0 ? { bar: { value: bar.value, max: bar.max } } : {}) }];
    });
    return { kind: "stats", tiles };
  }
  if (o?.kind === "figure") return { kind: "figure", value: str(o.value, 40), caption: str(o.caption, 120), ...opt("detail", o.detail), ...link(o.href) };
  return { kind: "error", message: "The plugin's function gave no widget data (a list, stats or a figure)." };
}

/** A plugin's part run: its lambda (no Notebook) or its function. */
async function runPart(plugin: string, part: { function?: string; lambda?: string }, args: Record<string, unknown>): Promise<unknown> {
  if (part.lambda) return (await import("./mcp-plugin-tools")).runOwnLambda(plugin, part.lambda, args);
  return runPluginFunction(plugin, part.function!, args);
}

/**
 * The daily series you may see, as a select's options — your own databases' fields first (optionsFrom: "series"). Kept until the
 * database changes (kernel/storage/memo.ts): every widget's settings ask for them each time its data or its badge is read, and
 * making them reads every database's schema and rows (110 ms with 40 databases).
 */
const seriesOptions = (): { value: string; label: string }[] => dbMemo(`workspace.series-options:${getLanguage()}`, readSeriesOptions);
function readSeriesOptions(): { value: string; label: string }[] {
  try {
    // (lib/series reads the kernel's series — the series.catalog flow action's list)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { seriesCatalog } = require("@/lib/series/series") as typeof import("@/lib/series/series");
    return seriesCatalog()
      .sort((a, b) => Number(b.id.startsWith("db:")) - Number(a.id.startsWith("db:")))
      .map((s) => ({ value: s.id, label: s.label }));
  } catch {
    return [];
  }
}

workspaceWidgets.provide("ext:widgets", () =>
  enabledPlugins().flatMap((p) => {
    const list = p.manifest.contributes.widgets.map(
      (w): WorkspaceWidget => ({
        // (a port takes over the built-in widget's id it replaces: the widgets on your pages are its own then)
        id: w.replaces ?? `${p.id}.${w.id}`,
        label: w.label,
        icon: w.icon,
        description: w.description || p.manifest.name,
        size: w.size,
        ttl: w.ttl,
        ...(w.replaces ? { replaces: w.replaces } : {}),
        get settings() {
          return w.settings.map(({ optionsFrom, ...s }) => {
            if (optionsFrom !== "series") return s;
            const options = seriesOptions();
            return { ...s, kind: "select" as const, options, default: s.default ?? options[0]?.value ?? "" };
          });
        },
        data: async (config) => widgetDataFrom(await runPart(p.id, { function: w.function, lambda: w.lambda }, { config })),
        ...(w.act || w.actLambda || w.actFlow
          ? {
              act: async (action: string, payload: Record<string, string>, config: Record<string, string | number | boolean>) => {
                // (a flow: it may write what its package was allowed — Finances' "add to contracts"; a lambda or function only reads)
                if (w.actFlow) {
                  const { runFlow } = await import("./flows/engine");
                  const r = await runFlow(w.actFlow, { action, payload, config }, { trigger: { kind: "manual" } });
                  if (r.status === "failed") throw new Error(r.error ?? "The action failed.");
                  return obj(r.output)?.kind ? widgetDataFrom(r.output) : undefined;
                }
                const v = await runPart(p.id, { function: w.act, lambda: w.actLambda }, { action, payload, config });
                return obj(v)?.kind ? widgetDataFrom(v) : undefined;
              },
            }
          : {}),
      }),
    );
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);

// ---------------------------------------------------------------------------
// Entries under pages in the Workspace tree
// ---------------------------------------------------------------------------

/** A page-nav function's answer: per page (by id) its entries. */
export function pageNavFrom(v: unknown): PageNav[] {
  return (Array.isArray(v) ? v : []).slice(0, 50).flatMap((x): PageNav[] => {
    const o = obj(x);
    const pageId = Number(o?.pageId);
    if (!o || !Number.isInteger(pageId) || pageId <= 0 || !Array.isArray(o.entries)) return [];
    const entries = o.entries.slice(0, 100).flatMap((e) => {
      const n = obj(e);
      if (!n || !str(n.id) || !str(n.label)) return [];
      return [{ id: str(n.id, 200), label: str(n.label, 80), icon: str(n.icon, 8) || "•", n: typeof n.n === "number" ? Math.max(0, Math.floor(n.n)) : 0, ...opt("group", n.group, 60), ...inside(n.href) }];
    });
    return [{ pageId, entries }];
  });
}

pageNavProviders.provide("ext:pageNav", () =>
  enabledPlugins().flatMap((p) => p.manifest.contributes.pageNav.map((n) => ({ plugin: who(p), impl: { navs: async () => pageNavFrom(await runPluginFunction(p.id, n.function, {})) } }))),
);

// ---------------------------------------------------------------------------
// The review queue: what waits for your word, and links to pages where things wait
// ---------------------------------------------------------------------------

/** A review list function's answer as the queue's entries (each needs at least one button). */
export function reviewEntriesFrom(v: unknown): ReviewEntry[] {
  return (Array.isArray(v) ? v : []).slice(0, 200).flatMap((x): ReviewEntry[] => {
    const o = obj(x);
    if (!o || !str(o.id) || !str(o.title)) return [];
    const actions = buttons(o.actions, (b) => (b.primary === true ? { primary: true } : {}));
    if (!actions.length) return [];
    return [{ id: str(o.id, 200), title: str(o.title, 500), ...opt("detail", o.detail, 2000), ...(typeof o.confidence === "number" ? { confidence: Math.max(0, Math.min(1, o.confidence)) } : {}), ...inside(o.href), actions }];
  });
}

reviewSources.provide("ext:reviewSources", () =>
  enabledPlugins().flatMap((p) => {
    const list = p.manifest.contributes.reviewSources.map(
      (s): ReviewSource => ({
        id: `${p.id}-${s.id}`,
        label: s.label,
        list: async () => reviewEntriesFrom(await runPart(p.id, { function: s.list, lambda: s.listLambda }, {})),
        act: async (item, action) => {
          // (a flow: it may write what its package was allowed; a function only what it was granted)
          if (s.actFlow) {
            const { runFlow } = await import("./flows/engine");
            const r = await runFlow(s.actFlow, { item, action }, { trigger: { kind: "manual" } });
            if (r.status === "failed") throw new Error(r.error ?? "The action failed.");
            const said = obj(r.output)?.message;
            return typeof said === "string" && said ? said.slice(0, 500) : undefined;
          }
          const v = await runPluginFunction(p.id, s.act!, { item, action });
          return typeof v === "string" ? v.slice(0, 500) : undefined;
        },
      }),
    );
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);

reviewLinks.provide("ext:reviewLinks", () =>
  enabledPlugins().flatMap((p) => {
    const list = p.manifest.contributes.reviewLinks.map(
      (l): ReviewLink => ({
        id: `${p.id}-${l.id}`,
        label: l.label,
        href: l.href,
        count: async () => {
          const n = Number(await runPluginFunction(p.id, l.count, {}));
          return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
        },
      }),
    );
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);

// ---------------------------------------------------------------------------
// Daily series for the Correlations (contributes.seriesProviders): a lambda gives them for a period
// ---------------------------------------------------------------------------

/** A series lambda's answer as series: each with its values as a day → number object. */
export function seriesFrom(v: unknown): Series[] {
  return (Array.isArray(v) ? v : []).slice(0, 200).flatMap((x): Series[] => {
    const o = obj(x);
    const id = str(o?.id, 120);
    const label = str(o?.label, 160);
    if (!o || !id || !label) return [];
    const kind = o.kind === "ordinal" || o.kind === "binary" ? o.kind : "number";
    const values = new Map<string, number>();
    for (const [day, n] of Object.entries(obj(o.values) ?? {})) if (/^\d{4}-\d{2}-\d{2}$/.test(day) && typeof n === "number" && Number.isFinite(n)) values.set(day, n);
    return [{ id, label, group: str(o.group, 60) || label, kind, ...(str(o.unit, 20) ? { unit: str(o.unit, 20) } : {}), ...(Array.isArray(o.levels) ? { levels: o.levels.map((l) => str(l, 40)).filter(Boolean).slice(0, 12) } : {}), values }];
  });
}

correlationSeries.provide("ext:series", () =>
  enabledPlugins().flatMap((p) => {
    const list = p.manifest.contributes.seriesProviders.map(
      (s): SeriesProvider => ({
        id: s.replaces ?? `${p.id}.${s.id}`,
        series: async (range) => seriesFrom(await runPart(p.id, { lambda: s.lambda }, { from: range.from, to: range.to })),
      }),
    );
    return list.length ? [{ plugin: who(p), impl: list }] : [];
  }),
);
