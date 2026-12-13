/**
 * What a view's buttons and reads give an action. Which actions a view may do as you — the way the built-in screens' own buttons act:
 * your click is the yes, so no flow permission is asked — each action says itself (its `view`: "auto" a view by itself, "click" on a
 * click); the one check is src/os/rights.ts (whyNot, viewMay). Client-safe.
 */

/**
 * What a view's with= gives (texts by name) made into what the action takes: a dotted name is a key of an object (where.Status=Open,
 * values.Amount=5 → { where: { Status: "Open" } }), a text of JSON where the action takes JSON or a list ([3,4], {"a":1}) is read, true / false where it takes yes or no.
 */
export function shapeInput(input: Record<string, unknown>, fields: { name: string; type: string }[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const dot = k.indexOf(".");
    if (dot > 0 && dot < k.length - 1) {
      const head = k.slice(0, dot);
      const inner = out[head] && typeof out[head] === "object" && !Array.isArray(out[head]) ? (out[head] as Record<string, unknown>) : {};
      out[head] = { ...inner, [k.slice(dot + 1)]: v };
    } else out[k] = v;
  }
  for (const f of fields) {
    const v = out[f.name];
    // (yes / no as the action takes it: raw=true)
    if (f.type === "boolean" && typeof v === "string" && /^(true|false)$/i.test(v.trim())) out[f.name] = v.trim().toLowerCase() === "true";
    if ((f.type === "json" || f.type === "list") && typeof v === "string" && /^\s*[[{]/.test(v)) {
      try {
        out[f.name] = JSON.parse(v);
      } catch {
        /* left as it is: the action says what is wrong */
      }
    }
  }
  return out;
}
