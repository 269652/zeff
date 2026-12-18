import { compareVersions, satisfies } from "./semver";

/**
 * The building-block layer between plugins (docs/rsi.md, "The building-block layer"): a plugin offers parts (its manifest's `exports`)
 * and is built on others (`uses`: plugin id → the versions it works with). Pure — what is installed is given.
 *
 * - Installing one whose `uses` aren't there, or are there in a version it doesn't fit, is refused with what is missing.
 * - An update of a building block that a plugin installed here doesn't fit (a new major version: the release's declared break) waits
 *   until that plugin is adapted — nothing that works breaks; what stays to do is an offer to adapt it (src/rsi/change.ts).
 */

export type UsesInfo = { id: string; version: string; uses?: Record<string, string> };
export type Unmet = { id: string; range: string; have: string | null };

/** What a plugin uses that isn't there, or not in a version it fits. */
export function unmetUses(m: UsesInfo, installed: UsesInfo[]): Unmet[] {
  const have = new Map(installed.map((p) => [p.id, p.version]));
  return Object.entries(m.uses ?? {})
    .filter(([id, range]) => id !== m.id && !(have.has(id) && satisfies(have.get(id)!, range)))
    .map(([id, range]) => ({ id, range, have: have.get(id) ?? null }));
}

/** The plugins (installed) built on this one — directly or through others — nearest first. */
export function dependentsOf(id: string, installed: UsesInfo[]): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  for (let i = -1, at = id; ; at = out[++i]) {
    for (const p of installed)
      if (!seen.has(p.id) && Object.hasOwn(p.uses ?? {}, at)) {
        seen.add(p.id);
        out.push(p.id);
      }
    if (i + 1 >= out.length) return out;
  }
}

/** The installed plugins an update of `id` to `version` would break: those whose range for it the version doesn't fit. */
export function heldBy(id: string, version: string, installed: UsesInfo[]): Unmet[] {
  return installed.filter((p) => p.id !== id && Object.hasOwn(p.uses ?? {}, id) && !satisfies(version, p.uses![id])).map((p) => ({ id: p.id, range: p.uses![id], have: version }));
}

/** Whether going from one version to another is a declared break (a new major version; 0.x: a new minor). */
export function isBreaking(from: string | null, to: string): boolean {
  if (!from || compareVersions(to, from) <= 0) return false;
  const [a, b] = [from, to].map((v) => v.split(".").map(Number));
  return a[0] === 0 && b[0] === 0 ? b[1] !== a[1] : b[0] !== a[0];
}

/** In words, for the install's answer. */
export const unmetText = (u: Unmet[]): string => u.map((x) => `${x.id} ${x.range}${x.have ? ` (${x.have} is installed)` : " (not installed)"}`).join(", ");
