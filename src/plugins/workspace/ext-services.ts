/**
 * The kernel's services filled by external plugins (`contributes.services`, KERNEL_SERVICES in lib/kernel/contract.ts): a place of a
 * fixed shape — web.search — that the rest of Zeff calls the same way whoever answers. The first plugin that is on and fills it answers,
 * through its lambda; the answer is checked against the shape. Server only.
 */
import { enabledPlugins } from "@/lib/ext/registry";
import type { KernelService } from "@/lib/kernel/contract";
import { bookingOf } from "@/lib/bank/statements";
import { runOwnLambda } from "./mcp-plugin-tools";

/** Who fills a service now: the plugin and its lambda (none: undefined). */
export function serviceProvider(name: KernelService): { plugin: string; name: string; lambda: string } | undefined {
  for (const p of enabledPlugins()) {
    const s = p.manifest.contributes.services?.find((x) => x.name === name);
    if (s) return { plugin: p.id, name: p.manifest.name, lambda: s.lambda };
  }
  return undefined;
}

const clean = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const web = (u: unknown): string | null => {
  try {
    const url = new URL(String(u));
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** A link an answer may carry: one of Zeff's own pages ("/…") or a web address. */
const link = (u: unknown): string => {
  const s = String(u ?? "");
  return s.startsWith("/") && !s.startsWith("//") ? s.slice(0, 1000) : (web(s) ?? "");
};
/** data.query's results as an answer carries them: its fields, the rows' links held to Zeff's pages or the web. */
const queryResult = (r: unknown) => {
  const o = obj(r);
  return { ...o, rows: (Array.isArray(o.rows) ? o.rows : []).slice(0, 500).map((x) => ({ ...obj(x), href: obj(x).href == null ? null : link(obj(x).href) || null })) };
};

/** Each service's answer, checked against its shape. */
const SHAPES: Record<KernelService, (v: unknown) => unknown> = {
  "web.search": (v) => {
    const hits = (v as { hits?: unknown })?.hits;
    if (!Array.isArray(hits)) throw new Error("The web search answered without hits.");
    return {
      hits: hits.slice(0, 10).flatMap((h) => {
        const o = h && typeof h === "object" ? (h as Record<string, unknown>) : {};
        const url = web(o.url);
        return url ? [{ title: clean(o.title, 200), url, snippet: clean(o.snippet, 500) }] : [];
      }),
    };
  },
  // (each booking checked — lib/bank/statements.ts)
  "bank.statement": (v) => {
    const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    if (!Array.isArray(o.bookings)) throw new Error("The statement was read without bookings.");
    return { account: clean(o.account, 40) || "Bank", bookings: o.bookings.slice(0, 50000).flatMap((b) => bookingOf(b) ?? []) };
  },
  "data.ask": (v) => {
    const o = obj(v);
    if (o.kind === "text") return { kind: "text", ...(typeof o.why === "string" && o.why.trim() ? { why: clean(o.why, 500) } : {}) };
    if (o.kind !== "structured") throw new Error('The question was answered without its kind ("text" or "structured").');
    const a = obj(o.answer);
    if (typeof a.answer !== "string") throw new Error("The answer from the data has no text.");
    return {
      kind: "structured",
      answer: {
        answer: a.answer.slice(0, 4000),
        sources: (Array.isArray(a.sources) ? a.sources : []).slice(0, 200).map((x) => {
          const s = obj(x);
          return { n: Math.trunc(Number(s.n)) || 0, title: clean(s.title, 300), url: link(s.url), heading: clean(s.heading, 200), excerpt: clean(s.excerpt, 500) };
        }),
        queries: (Array.isArray(a.queries) ? a.queries : []).slice(0, 3).map(queryResult),
        model: typeof a.model === "string" ? clean(a.model, 80) : null,
        durationMs: a.durationMs != null && Number.isFinite(Number(a.durationMs)) ? Number(a.durationMs) : null,
      },
    };
  },
};

/**
 * A service answered by the plugin that fills it; undefined: none does. Its lambda failing is a problem of the lambda (lambdas/run.ts);
 * an answer in another shape is one too, here — with what the service takes, for the AI to repair the lambda.
 */
export async function runService(name: KernelService, input: Record<string, unknown>): Promise<unknown> {
  const p = serviceProvider(name);
  if (!p) return undefined;
  const answer = await runOwnLambda(p.plugin, p.lambda, input);
  try {
    return SHAPES[name](answer);
  } catch (err) {
    const { recordProblem } = await import("@/lib/problems");
    const { KERNEL_SERVICES } = await import("@/lib/kernel/contract");
    recordProblem({
      kind: "lambda",
      ref: p.lambda,
      title: `“${p.name}” answered ${name} in a shape it doesn't take`,
      href: `/studio?lambda=${encodeURIComponent(p.lambda)}`,
      error: err instanceof Error ? err.message : String(err),
      detail: { note: `The kernel's service ${name} takes ${KERNEL_SERVICES[name].output}. Part of the plugin ${p.plugin}.` },
    });
    throw err;
  }
}
