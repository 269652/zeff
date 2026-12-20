/**
 * What a header button's status flow or action answers (manifest headerItems[].status), as the button takes it: another emoji instead of
 * its own, a dot when something there is new, a tooltip. Nothing else is read of the answer — no markup, no nested fields. Pure;
 * client-safe.
 */
export type HeaderStatus = { icon: string | null; dot: boolean; tip: string | null };

const EMOJI = /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]{1,8}$/u;

export function headerStatus(raw: unknown): HeaderStatus {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const icon = typeof o.icon === "string" && EMOJI.test(o.icon.trim()) ? o.icon.trim() : null;
  const tip = typeof o.tip === "string" && o.tip.trim() ? o.tip.trim().slice(0, 160) : null;
  return { icon, dot: o.dot === true, tip };
}
