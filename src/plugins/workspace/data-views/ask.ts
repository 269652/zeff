import { errorMessage } from "@/lib/errors";
import type { KnowledgeAnswer } from "@/plugins/knowledge/shared";
import type { StructuredAnswer } from "./shared";

/**
 * A question in words over the data views: answered by the plugin that fills the kernel's service `data.ask` (the Questions plugin —
 * its lambda plans queries over data.views, runs them with data.query and phrases the answer citing the rows). Nothing here knows how
 * it plans or what its prompts say. Server only.
 */

export type Routed = { kind: "text"; why?: string } | { kind: "structured"; answer: StructuredAnswer };

/** Whether a plugin answers questions in words now. */
export async function canAsk(): Promise<boolean> {
  const { serviceProvider } = await import("../ext-services");
  return !!serviceProvider("data.ask");
}

/**
 * A question routed and, when it is about the data, answered from it — by the plugin that fills `data.ask`. "text": the knowledge's
 * answer is wanted (or no plan held up). null: no plugin fills it.
 */
export async function askStructured(question: string, history: { role: string; text: string }[], via: "chat" | "mcp" = "chat"): Promise<Routed | null> {
  const { runService } = await import("../ext-services");
  const r = await runService("data.ask", { question, history: history.slice(-6), via });
  return (r as Routed | undefined) ?? null;
}

/**
 * The knowledge chat's router: a question about the data answered from it, as the chat's answer (with the queries); null — a text
 * question, no plugin answering, or the plugin failing (a problem of its) — leaves it to the knowledge.
 */
export async function chatAnswer(question: string, history: { role: string; text: string }[]): Promise<KnowledgeAnswer | null> {
  try {
    const r = await askStructured(question, history, "chat");
    if (!r || r.kind !== "structured") return null;
    return { answer: r.answer.answer, sources: r.answer.sources, entities: [], searchedFor: "", model: r.answer.model, durationMs: r.answer.durationMs, structured: { queries: r.answer.queries } };
  } catch (err) {
    // (the plugin's lambda failing, or answering in another shape, is a problem of its already: ext-services.ts)
    console.error("[data.ask]", errorMessage(err));
    return null;
  }
}
