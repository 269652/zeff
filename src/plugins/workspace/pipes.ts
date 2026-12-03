/**
 * The pipe — `value | filter | filter(…)` — as cards, views and flows write it: cut here, in one place. What a filter does is each
 * language's own (card-template.ts FILTERS, view-template.ts LIST_FILTERS, flows/expr.ts FLOW_FILTERS); what is shared between views
 * and flows, and where the same name means something else, is in view-filters.ts. Pure; client-safe.
 */

/**
 * Cuts at the single bars: not inside quotes, brackets, braces or parentheses, and not `||`. The parts trimmed.
 * `escapes`: a backslash inside quotes keeps the next character (a flow's expression: 'it\'s') — a card's and a view's quotes end at
 * the next quote.
 */
export function splitPipes(s: string, opts: { escapes?: boolean } = {}): string[] {
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === "\\" && opts.escapes) cur += s[++i] ?? "";
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "|" && depth === 0 && s[i + 1] !== "|" && s[i - 1] !== "|") {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim());
}
