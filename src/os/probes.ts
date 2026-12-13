import { getPref, setPref } from "@/lib/prefs";
import { t } from "@/lib/i18n/server";

/**
 * Probes (docs/kernel-and-os.md, "How Zeff notices and repairs"): the checks the plugins that are on keep on what they set up
 * (contributes.probes — Jira connected, each followed board readable, the cloned repositories where Repos says). The clock asks the
 * ones that are due (src/plugins/workspace/server.ts, once a minute in each account); a probe that doesn't hold is a problem of its
 * plugin (kind probe, `<plugin>:<probe>`) — the Problems page, the notifications, the assistant's repair on trial —, over when it
 * holds again. A check asks a kernel action a view may do by itself, never anything that changes something. Server only.
 */

export type Probe = {
  plugin: string;
  version: string;
  id: string;
  /** What holds, in the account's language ("Jira is connected"). */
  label: string;
  check: { do: string; with: Record<string, string | number | boolean>; is: string };
  /** Minutes between two asks. */
  every: number;
  fix: string;
  href?: string;
};

export type ProbeState = { at: string; ok: boolean; error?: string };

const STATE = "os.probes";

/** Every probe the plugins that are on bring. */
export async function allProbes(): Promise<Probe[]> {
  const { enabledPlugins } = await import("@/lib/ext/registry");
  return enabledPlugins().flatMap((p) =>
    (p.manifest.contributes.probes ?? []).map((x): Probe => ({ plugin: p.id, version: p.manifest.version, id: x.id, label: t(x.label), check: { do: x.check.do, with: x.check.with ?? {}, is: x.check.is }, every: x.every, fix: x.fix ? t(x.fix) : "", ...(x.href ? { href: x.href } : {}) })),
  );
}

export const probeRef = (p: Pick<Probe, "plugin" | "id">): string => `${p.plugin}:${p.id}`;

/** How each probe went the last time it was asked (by its ref). */
export const probeStates = (): Record<string, ProbeState> => {
  try {
    return getPref<Record<string, ProbeState>>(STATE, {});
  } catch {
    return {};
  }
};

/** The paths a check reads ("ok && !error || !configured" → ok, error, configured). */
const pathsOf = (is: string): string[] => [...new Set(is.split(/&&|\|\|/).map((x) => x.trim().replace(/^!/, "")).filter(Boolean))];

/**
 * What a probe that doesn't hold found, in a line: the values its check reads, and what its answer says went wrong (error, message)
 * — only those (an answer may hold more than a problem should keep), cut short and redacted.
 */
async function whyNot(answer: unknown, is: string): Promise<string> {
  const { valueAt } = await import("@/plugins/workspace/flows/view-actions");
  const { redact } = await import("@/lib/problems");
  const shown = (v: unknown) => {
    const s = v === undefined ? "nothing" : JSON.stringify(v);
    return s.length > 120 ? `${s.slice(0, 119)}…` : s;
  };
  const read = pathsOf(is).map((p) => `${p} = ${shown(valueAt(answer, p))}`);
  const said = ["error", "message"].flatMap((k) => {
    const v = valueAt(answer, k);
    return typeof v === "string" && v.trim() && !pathsOf(is).includes(k) ? [`${k}: ${v.trim().slice(0, 300)}`] : [];
  });
  return redact(`It doesn't hold (${is}): ${[...read, ...said].join("; ")}`);
}

/** One probe asked now: its state kept, its problem recorded or over. Whether it holds. */
export async function runProbe(p: Probe): Promise<ProbeState> {
  const { doViewAction, holds } = await import("@/plugins/workspace/flows/view-actions");
  const { recordProblem, partWentWell } = await import("@/lib/problems");
  const ref = probeRef(p);
  let state: ProbeState;
  try {
    const answer = await doViewAction(p.check.do, p.check.with, { auto: true });
    state = holds(answer, p.check.is) ? { at: new Date().toISOString(), ok: true } : { at: new Date().toISOString(), ok: false, error: await whyNot(answer, p.check.is) };
  } catch (e) {
    state = { at: new Date().toISOString(), ok: false, error: `${p.check.do} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 600) };
  }
  if (state.ok) partWentWell("probe", ref);
  else
    recordProblem({
      kind: "probe",
      ref,
      title: t("“{label}” doesn't hold", { label: p.label }),
      href: p.href ?? null,
      error: state.error ?? "doesn't hold",
      detail: { via: "the clock (a probe)", note: [p.fix && `What sets it right: ${p.fix}`, `Check: ${p.check.do}${Object.keys(p.check.with).length ? ` with ${JSON.stringify(p.check.with)}` : ""} — is: ${p.check.is}`].filter(Boolean).join(" · ") },
      owner: { layer: "app", plugin: p.plugin, version: p.version, part: `probe ${p.id}` },
    });
  setPref(STATE, { ...probeStates(), [ref]: state });
  return state;
}

/** The probes that are due (asked longer ago than their `every`, or never), asked one after the other. With `all`: every one, now. */
export async function runDueProbes(o: { now?: number; all?: boolean } = {}): Promise<{ ran: string[]; failing: string[] }> {
  const now = o.now ?? Date.now();
  const states = probeStates();
  const ran: string[] = [];
  const failing: string[] = [];
  for (const p of await allProbes()) {
    const last = states[probeRef(p)];
    if (!o.all && last && now - Date.parse(last.at) < p.every * 60000) continue;
    const s = await runProbe(p);
    ran.push(probeRef(p));
    if (!s.ok) failing.push(probeRef(p));
  }
  return { ran, failing };
}

/** Every probe with how it went last (the Problems page, the assistant). */
export async function probeOverview(): Promise<(Probe & { state: ProbeState | null })[]> {
  const states = probeStates();
  return (await allProbes()).map((p) => ({ ...p, state: states[probeRef(p)] ?? null }));
}
