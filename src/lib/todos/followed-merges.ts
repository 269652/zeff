import { getPref, setPref } from "@/lib/prefs";

/**
 * Merges you just ran, kept a while: the action leaves the todo once it ran, so this is what still says which merge request's pipeline
 * to follow (the board's ticket, the todo's panel).
 */
export type FollowedMerge = { project: string; iid: number; todo: number; ticket: string; at: string };

const KEY = "todos.followed-merges";
/** How long a merge's pipeline is shown. */
const FOLLOW_MS = 3 * 3_600_000;

export const followedMerges = (): FollowedMerge[] => getPref<FollowedMerge[]>(KEY, []).filter((m) => Date.now() - Date.parse(m.at) < FOLLOW_MS);

export function followMerge(m: Omit<FollowedMerge, "at">): void {
  setPref(KEY, [...followedMerges().filter((x) => x.project !== m.project || x.iid !== m.iid), { ...m, at: new Date().toISOString() }]);
}
