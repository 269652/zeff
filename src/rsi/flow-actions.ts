import type { FlowAction } from "@/plugins/workspace/flows/actions";

/**
 * The RSI layer for flows and views (docs/rsi.md): what can be done about a part (rsi.offers — a view reads it by itself, <improve>
 * shows it), doing one (rsi.act — your click), the rules (rsi.rules, rsi.rules.save, rsi.check), and if (doesntWork) makeItWork() for a
 * flow's step (rsi.attempt). Server only.
 */
export const RSI_FLOW_ACTIONS: FlowAction[] = [
  {
    name: "trail.next",
    group: "rsi",
    label: "What you usually do next",
    summary:
      "Where you usually go from here, read from what you did (pages only — names and numbers, nothing a page said; nothing is asked of an AI): at a sitting's start where the last one ended (kind resume), then the pages that followed this one in your sittings — the recent ones and those at this time of day counting more (kind next, twice or more). Each with its address, a title (a Workspace page's), how often and its share. Besides: where you are (here: its address and title) and the pages you open most (often, twice or more — not here): what a small model may pick from (an AI task of a plugin's flow). path: the address you are at. Reads only.",
    input: [{ name: "path", type: "text", required: true, help: "The address you are at: /workspace/12" }, { name: "max", type: "number", default: 4 }],
    output: "{ steps: [{ kind, href, title, n, share }], count, here: { href, title }, often: [{ kind, href, title, n, share }] }",
    view: "auto",
    run: async (i) => {
      const { usesSince } = await import("@/lib/usage");
      const { hereOf, hrefOf, nextSteps, oftenPages } = await import("./anticipate");
      const trail = usesSince(30, 5000).filter((u) => u.kind === "page");
      const here = hereOf(String(i.path ?? "/"), trail.map((u) => u.name));
      const steps = nextSteps(trail, here, new Date(), { max: Math.min(8, Math.max(1, Number(i.max) || 4)) });
      const { isInstalled } = await import("@/plugins/state");
      const pageTitle = async (s: { name: string; ref: string }) => {
        if (!s.ref || !s.name.startsWith("/workspace/") || !isInstalled("workspace")) return "";
        const p = (await import("@/plugins/workspace/store")).getPage(Number(s.ref));
        return p ? `${p.icon ? `${p.icon} ` : ""}${p.title || "Untitled"}` : "";
      };
      const said = (list: typeof steps) => Promise.all(list.map(async (s) => ({ kind: s.kind, href: s.href, title: (await pageTitle(s)) || titleOfRoute(s.name), n: s.n, share: s.share })));
      const out = await said(steps);
      const path = String(i.path ?? "/").split(/[?#]/)[0] || "/";
      return { steps: out, count: out.length, here: { href: hrefOf(here.name, here.ref) ?? path, title: (await pageTitle(here)) || titleOfRoute(here.name) }, often: await said(oftenPages(trail, here, new Date())) };
    },
  },
  {
    name: "rsi.offers",
    group: "rsi",
    label: "What can be improved",
    summary: "What is going on with a part — or all — and what could be done about it, by the rules in force: each offer with its situation (fails, slow, routine …), its intent (repair, automate …), how safe it is and its button's words. Reads only.",
    input: [{ name: "subject", type: "text", help: "A part: flow:12, tool:browser-mcp/*, view:* — empty: all" }],
    output: "{ offers: [{ key, kind, subject, title, intent, safety, label, href, rule, from }], count }",
    view: "auto",
    run: async (i) => {
      const { improve } = await import("./engine");
      const offers = await improve(String(i.subject ?? "").trim() || undefined);
      return { offers, count: offers.length };
    },
  },
  {
    name: "rsi.act",
    group: "rsi",
    label: "Do what an offer says",
    summary: "Does one offer of rsi.offers (its key) within its safety: look, repair (the repair assistant — one undo entry), propose/automate/build-tool/learn (a proposal in the review queue, built on Apply), escalate (to the developer). Never writes to the outside. A view only on your click.",
    input: [{ name: "key", type: "text", required: true }],
    output: "{ message, href?, job?, proposal? }",
    writes: true,
    view: "click",
    run: async (i, ctx) => {
      const key = String(i.key ?? "").trim();
      if (!key) throw new Error("Which offer? Give its key.");
      if (ctx.dryRun) return { dryRun: true, would: key };
      return (await import("./engine")).act(key);
    },
  },
  {
    name: "rsi.rules",
    group: "rsi",
    label: "The rules for self-improvement",
    summary: "Your rules (their text, to change), the rules in force — yours, the plugins', Zeff's — and the goals, with what doesn't compile where.",
    input: [],
    output: "{ own, defaults, rules: [{ text, from, weak? }], goals: [{ text, from }], errors: [{ line, col, message, text }] }",
    view: "auto",
    run: async () => {
      const r = await import("./rules");
      const all = await r.rulesInForce();
      // (a rule whose interventions mostly didn't make their situation go away is marked weak — effects.ts; its text stays yours to change)
      const weak = new Set((await (await import("./effects")).ruleEffects()).filter((e) => e.weak).map((e) => e.rule));
      return { own: r.ownRules(), defaults: r.DEFAULT_RULES, rules: all.rules.map((x) => ({ text: x.text, from: x.from, ...(weak.has(x.text) ? { weak: true } : {}) })), goals: all.goals.map((x) => ({ text: x.text, from: x.from })), errors: all.errors };
    },
  },
  {
    name: "rsi.report",
    group: "rsi",
    label: "Benchmark from real use",
    summary: "The repairs of real problems in this account and what the rules achieved, over a period — anonymous (kinds, classes of errors, counts and times; no names, titles, error texts or AI answers; your own and the plugins' rules only numbered): a summary (how many were reproduced red and green after, taken back, flagged, kept, rolled back, verified, came back; median times), the same by kind, error class and who started them, the rules' records, and one line per repair. JSON to download and publish. Reads only.",
    input: [{ name: "days", type: "number", help: "Only the last … days — empty: all" }],
    output: "{ schema, zeff, generated, period, summary, byKind, byErrorClass, byStarter, rules, repairs, notes, kinds: [{ kind, repairs, reproduced, green, kept, rolledBack, verified, recurred, flagged }], json }",
    view: "auto",
    run: async (i) => {
      const days = Number(i.days) > 0 ? Math.round(Number(i.days)) : undefined;
      const r = await (await import("./report")).repairReport(days);
      // (a row per kind, for a table; json: the whole report, to download)
      const kinds = Object.entries(r.byKind).map(([kind, s]) => ({ kind, repairs: s.repairs, reproduced: s.reproduced, green: s.green, kept: s.kept, rolledBack: s.rolledBack, verified: s.verified, recurred: s.recurred, flagged: s.flagged }));
      return { ...r, kinds, json: JSON.stringify(r, null, 1) };
    },
  },
  {
    name: "rsi.effects",
    group: "rsi",
    label: "What the rules achieved",
    summary: "Each rule's record: how often something was done by it (tries), how often its situation went away within a few days afterwards (helped) or stayed (persisting), its weight ((helped+1)/(decided+2)) and whether it is weak (4 or more decided, weight under ¼). Offers are ordered by it. Reads only.",
    input: [],
    output: "{ effects: [{ rule, tries, helped, persisting, unknown, weight, weak }], weak }",
    view: "auto",
    run: async () => {
      const effects = await (await import("./effects")).ruleEffects();
      return { effects, weak: effects.filter((e) => e.weak).length };
    },
  },
  {
    name: "rsi.check",
    group: "rsi",
    label: "Check rules",
    summary: "Compiles rules in the RSI language without saving them: how many rules and goals, and what is wrong where (line, column, what).",
    input: [{ name: "text", type: "text", required: true }],
    output: "{ ok, rules, goals, errors: [{ line, col, message, text }] }",
    view: "auto",
    run: async (i) => {
      const c = (await import("./language")).compile(String(i.text ?? ""));
      return { ok: !c.errors.length, rules: c.rules.length, goals: c.goals.length, errors: c.errors };
    },
  },
  {
    name: "rsi.rules.save",
    group: "rsi",
    label: "Save your rules",
    summary: "Saves your rules for self-improvement (they go before the plugins' and Zeff's) — only when every line compiles; else nothing is saved and it says what is wrong where. A view only on your click.",
    input: [{ name: "text", type: "text", help: "The whole text, one rule a line" }],
    output: "{ ok, errors }",
    writes: true,
    view: "click",
    run: async (i, ctx) => {
      if (ctx.dryRun) return { dryRun: true };
      const c = (await import("./rules")).saveOwnRules(String(i.text ?? ""));
      return { ok: !c.errors.length, errors: c.errors, what: c.errors.length ? `${c.errors.length} line(s) don't compile — nothing saved.` : `Saved: ${c.rules.length} rule(s), ${c.goals.length} goal(s).` };
    },
  },
  {
    name: "rsi.slot",
    group: "rsi",
    label: "An adaptive slot's order",
    summary: "What an adaptive slot (<adaptive name=…>) shows first: the candidates you pinned, those you hid, what it learned from use (a factor each — moved up ×2, down ×½ by the rules) and why. Reads only.",
    input: [{ name: "name", type: "text", required: true, help: "The slot's name (today.side, ticket.top …)" }],
    output: "{ slot, pinned, hidden, learned: { <id>: factor }, why: { <id>: [lines] } }",
    view: "auto",
    run: async (i) => (await import("./slots")).slotView(String(i.name ?? "")),
  },
  ...(["pin", "hide", "reset"] as const).map(
    (what): FlowAction => ({
      name: `rsi.slot.${what}`,
      group: "rsi",
      label: what === "pin" ? "Pin in a slot" : what === "hide" ? "Hide in a slot" : "Reset a slot",
      summary:
        what === "pin"
          ? "📌 A candidate of an adaptive slot shown first, always (on: false takes the pin off). Your say wins over what it learned. A view only on your click."
          : what === "hide"
            ? "A candidate of an adaptive slot never shown there (on: false shows it again). A view only on your click."
            : "An adaptive slot forgets: no pins, nothing hidden, and what it learned counts from now. A view only on your click.",
      input: [{ name: "name", type: "text", required: true }, ...(what === "reset" ? [] : [{ name: "id", type: "text" as const, required: true }, { name: "on", type: "boolean" as const }])],
      output: "{ pinned, hidden }",
      writes: true,
      view: "click",
      run: async (i, ctx) => {
        if (ctx.dryRun) return { dryRun: true };
        const s = await import("./slots");
        const name = String(i.name ?? "");
        const o = what === "reset" ? s.resetSlot(name) : (what === "pin" ? s.pinSlotItem : s.hideSlotItem)(name, String(i.id ?? ""), i.on !== false);
        return { pinned: o.pinned, hidden: o.hidden };
      },
    }),
  ),
  {
    name: "rsi.attempt",
    group: "rsi",
    label: "Try, and make it work",
    summary: "if (doesntWork) makeItWork(): does another action (do, with), tries it again when it fails (retries, waiting longer each time), then the fallback action — and when it never worked, records a problem of the part (subject) that the rules take up (by default: the repair). Its answer is the action's (or the fallback's); failing for good it fails, or gives `otherwise` when that is set.",
    input: [
      { name: "do", type: "text", required: true, help: "The action to try (http.get, lambda.run …)" },
      { name: "with", type: "json", help: "Its input" },
      { name: "subject", type: "text", help: "The part it is (flow:<page>:<name>, tool:…) — default: the flow" },
      { name: "retries", type: "number", help: "Tries after the first (default 2, at most 5)" },
      { name: "fallback", type: "text", help: "Another action, when every try failed" },
      { name: "fallbackWith", type: "json", help: "The fallback's input" },
      { name: "otherwise", type: "json", help: "What it gives when nothing worked (instead of failing)" },
    ],
    output: "what the action (or the fallback) gave",
    run: async (i, ctx) => {
      const { flowActions, runAction } = await import("@/plugins/workspace/flows/actions");
      const find = (name: string) => {
        const a = flowActions().find((x) => x.name === name);
        if (!a) throw new Error(`There is no action “${name}”.`);
        if (a.name === "rsi.attempt") throw new Error("rsi.attempt can't try itself.");
        return a;
      };
      const main = find(String(i.do ?? "").trim());
      const input = (i.with && typeof i.with === "object" ? i.with : {}) as Record<string, unknown>;
      const fb = String(i.fallback ?? "").trim() ? find(String(i.fallback).trim()) : null;
      const fbInput = (i.fallbackWith && typeof i.fallbackWith === "object" ? i.fallbackWith : {}) as Record<string, unknown>;
      const { attempt } = await import("./attempt");
      return attempt(String(i.subject ?? "").trim() || `flow:${ctx.flow}`, () => runAction(main, input, ctx), {
        retries: i.retries == null ? 2 : Number(i.retries),
        ...(fb ? { fallback: () => runAction(fb, fbInput, ctx) } : {}),
        ...(i.otherwise !== undefined ? { otherwise: "value" as const, value: i.otherwise } : {}),
        record: !ctx.dryRun,
      });
    },
  },
];

/** A route in words, when it is no Workspace page: its last part ("/feierabend" → "Feierabend", "/" → "Home"). */
function titleOfRoute(name: string): string {
  const part = name.split("/").filter((x) => x && !x.startsWith("[")).pop();
  return part ? part.charAt(0).toUpperCase() + part.slice(1).replace(/-/g, " ") : "Home";
}
