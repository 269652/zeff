import type { Attention } from "@/lib/attention";
import { enabledPlugins } from "@/lib/ext/registry";
import { t } from "@/lib/i18n/server";
import { getPref, setPref } from "@/lib/prefs";

/**
 * Offers in the header's 🔔: something a plugin does for you on one click (switch GitLab to its API, finish a setup), declared in its
 * manifest (contributes.offers) and shown while its check holds — taken with its button (its action done as your click: os/rights.ts), or
 * put away with "Not now", which this account keeps. The kernel knows none of them. Server only.
 */

type Declared = { key: string; plugin: string; id: string; icon: string; title: string; body: string; label: string; do: string; with: Record<string, unknown>; show: { do: string; with?: Record<string, unknown>; is: string }; href?: string };

/** The offers "Not now" put away (their keys) — this account's. */
const DISMISSED = "offers.dismissed";

const dismissed = (): string[] => {
  const v = getPref<unknown>(DISMISSED, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

/** Every offer the enabled plugins declare, by its key (offer:<plugin>:<id>). */
function declared(): Declared[] {
  try {
    return enabledPlugins().flatMap((p) => (p.manifest.contributes.offers ?? []).map((o) => ({ ...o, key: `offer:${p.id}:${o.id}`, plugin: p.id })));
  } catch {
    return [];
  }
}

/**
 * Whether a click may do the offer's action (os/rights.ts) — one it may not is a problem of its plugin's (its manifest names an action no
 * button may do: for the assistant to repair), and isn't offered.
 */
async function clickable(o: Declared): Promise<boolean> {
  const { flowAction } = await import("@/plugins/workspace/flows/actions");
  const { whyNot } = await import("@/os/rights");
  const { recordProblem, partWentWell } = await import("@/lib/problems");
  const ref = `${o.plugin}:offer ${o.id} action`;
  const why = whyNot({ kind: "click" }, flowAction(o.do) ?? o.do);
  if (!why) {
    partWentWell("probe", ref);
    return true;
  }
  recordProblem({ kind: "probe", ref, title: `The offer “${o.id}” names an action a click can't do`, error: why.slice(0, 300), detail: { note: `contributes.offers ${o.id}: do ${o.do}` }, owner: { layer: "app", plugin: o.plugin, part: `offer ${o.id}` } });
  return false;
}

/** The offers to show now, as the 🔔's items — one put away, or whose check fails or doesn't hold, is left out (the 🔔 is never broken by one). */
export async function shownOffers(): Promise<Attention[]> {
  const away = new Set(dismissed());
  const all = declared().filter((o) => !away.has(o.key));
  if (!all.length) return [];
  const { checkHolds } = await import("@/os/apps");
  const shown = await Promise.all(all.map(async (o) => ((await clickable(o)) && (await checkHolds(o.show, `offer ${o.id}`, o.plugin)) ? o : null)));
  return shown
    .filter((o): o is Declared => !!o)
    .map((o) => ({
      key: o.key,
      kind: "offer" as const,
      title: t(o.title),
      body: o.body ? t(o.body) : "",
      at: new Date(0).toISOString(),
      ...(o.href ? { href: o.href } : {}),
      offer: { icon: o.icon, label: t(o.label) },
      // (an offer waits for you in the 🔔 — no desktop ping)
      notify: false,
    }));
}

/**
 * An offer taken: its action done as your click — the one its plugin declares, looked up again by its key (the menu only names it). What
 * came of it (the answer's `what`), or that it was done. One that no longer holds is not done again.
 */
export async function takeOffer(key: string): Promise<string> {
  // (what the agents lack: set up or built — needs.ts)
  if (key.startsWith("need:")) return (await import("./needs")).takeNeed(key);
  const o = declared().find((d) => d.key === key);
  if (!o) throw new Error(t("That offer isn't there any more."));
  const { checkHolds, doViewAction } = await import("@/os/apps");
  if (!(await checkHolds(o.show, `offer ${o.id}`, o.plugin))) return t("Nothing left to do — it's done already.");
  const answer = await doViewAction(o.do, o.with);
  const what = answer && typeof answer === "object" ? (answer as { what?: unknown }).what : undefined;
  return typeof what === "string" && what.trim() ? what : t("Done.");
}

/** "Not now": the offer stays away for this account (a new offer of the plugin's, under another id, is shown). */
export function dismissOffer(key: string): void {
  const k = String(key ?? "");
  if (k.startsWith("need:")) return void import("./needs").then((m) => m.dismissNeed(k));
  if (!/^offer:[\w.-]+:[\w-]+$/.test(k)) throw new Error(t("That offer isn't there any more."));
  const had = dismissed();
  if (!had.includes(k)) setPref(DISMISSED, [...had, k].slice(-200));
}
