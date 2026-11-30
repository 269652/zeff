/**
 * Words as an id part: "Müller & Söhne GmbH" → "muller-sohne-gmbh". Lower case, accents folded (é → e, ß → ss; with
 * `umlauts`, ä → ae, ö → oe, ü → ue first, as a German reader spells them), anything else one "-", at most `max`
 * characters (never ending in "-"). For making a new id from a name — not for recomputing ids that are already stored.
 */
export function slugify(s: string, { max = 40, umlauts = false }: { max?: number; umlauts?: boolean } = {}): string {
  let x = s.toLowerCase();
  if (umlauts) x = x.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue");
  return x
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
}
