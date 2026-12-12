import { errorMessage } from "@/lib/errors";
import { workspaceWidgets, type WidgetConfig, type WidgetData, type WidgetSetting, type WorkspaceWidget } from "./widget-point";
import { currentAccountId } from "@/db/accounts";

/** The widgets of the installed plugins, and their data: settings held to their definition, the data kept a moment, a failing widget an error line. */

export type CatalogWidget = { id: string; plugin: string; label: string; icon: string; description: string; settings: WidgetSetting[]; actions: boolean; /** Shown with its header line (unless the block says otherwise). */ header: boolean };

/** Every widget there is — one id once: a built-in's before the port that takes over its id (the built-ins are registered first). */
const all = (): (WorkspaceWidget & { plugin: string })[] => {
  const seen = new Set<string>();
  return workspaceWidgets.list().flatMap((c) => c.impl.flatMap((w) => (seen.has(w.id) ? [] : (seen.add(w.id), [{ ...w, plugin: c.plugin }]))));
};

export const widgetCatalog = (): CatalogWidget[] => all().map((w) => ({ id: w.id, plugin: w.plugin, label: w.label, icon: w.icon, description: w.description, settings: w.settings ?? [], actions: !!w.act, header: w.header !== false }));

/** A widget by its id (none: not there, its plugin not installed). */
export const widgetById = (id: string): (WorkspaceWidget & { plugin: string }) | undefined => all().find((x) => x.id === id);

const find = (id: string) => {
  // (a port's widget answers for the built-in's id it replaces: the widgets on your pages go on working after the switch)
  const w = all().find((x) => x.id === id) ?? all().find((x) => x.replaces === id);
  if (!w) throw new Error(`There is no such widget “${id}”.`);
  return w;
};

/** A configuration as the widget's settings allow it: numbers within their range, a choice among its options, else the defaults. */
export function checkedConfig(w: WorkspaceWidget, raw: Record<string, unknown>): WidgetConfig {
  const out: WidgetConfig = {};
  for (const s of w.settings ?? []) {
    const v = raw[s.key];
    if (s.kind === "number") {
      const n = Number(v);
      const base = Number.isFinite(n) && v !== undefined && v !== "" ? n : Number(s.default ?? 0);
      out[s.key] = Math.min(s.max ?? Infinity, Math.max(s.min ?? -Infinity, Math.round(base)));
    } else if (s.kind === "select") out[s.key] = s.options?.some((o) => o.value === String(v)) ? String(v) : String(s.default ?? s.options?.[0]?.value ?? "");
    else if (s.kind === "checkbox") out[s.key] = v === undefined ? !!s.default : v === true || v === "true";
    else out[s.key] = typeof v === "string" ? v.slice(0, 200) : String(s.default ?? "");
    // A person picked from the suggestions: their id beside the name.
    if (s.kind === "person" && Number.isInteger(Number(raw[`${s.key}Id`])) && Number(raw[`${s.key}Id`]) > 0) out[`${s.key}Id`] = Number(raw[`${s.key}Id`]);
  }
  // The page the block stands on (widget-node.tsx): a person's widget on their page takes them.
  const page = Number(raw.__page);
  if (Number.isInteger(page) && page > 0) out.__page = page;
  return out;
}

const cache = new Map<string, { at: number; data: WidgetData }>();

/** A widget's data for these settings (kept `ttl` seconds). A widget that fails is an error line, not an error. */
export async function widgetData(id: string, rawConfig: Record<string, unknown>): Promise<WidgetData> {
  const w = find(id);
  const config = checkedConfig(w, rawConfig);
  // Per account (two served side by side): one's widget data is never the other's.
  const key = `${currentAccountId()}:${id}:${JSON.stringify(config)}${w.cacheKey ? `:${await w.cacheKey(config)}` : ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (w.ttl ?? 30) * 1000) return hit.data;
  let data: WidgetData;
  try {
    data = await w.data(config);
  } catch (e) {
    return { kind: "error", message: errorMessage(e) };
  }
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** A button of a widget: the plugin's `act` runs; the data after it (its answer, else read again). */
export async function widgetAct(id: string, action: string, payload: Record<string, string>, rawConfig: Record<string, unknown>): Promise<WidgetData> {
  const w = find(id);
  if (!w.act) throw new Error(`The widget “${w.label}” has no actions.`);
  const config = checkedConfig(w, rawConfig);
  const answer = await w.act(action, payload, config);
  for (const k of [...cache.keys()]) if (k.startsWith(`${currentAccountId()}:${id}:`)) cache.delete(k);
  return answer ?? (await widgetData(id, config));
}
