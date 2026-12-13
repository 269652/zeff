import { prefixedUrl } from "@/lib/redirect";
import { isInstalled } from "@/plugins/state";
import { getTodo } from "@/lib/todos/store";
import { mergedIntoChain } from "@/lib/todos/merge";

/** /t/37: T-37 — its panel on the Todos page (/todos: the Todos plugin's), among the open ones or the done ones when it is settled. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isInstalled("todos")) return Response.redirect(prefixedUrl("/plugins", request.url), 307);
  const { id } = await ctx.params;
  const n = Number(String(id).replace(/^t-?/i, ""));
  // A duplicate that was merged leads to the todo that kept its id.
  const t = Number.isInteger(n) && n > 0 ? getTodo(mergedIntoChain(n)) : undefined;
  const { todosState } = await import("@/plugins/workspace/todos-app");
  const q = todosState({ todos: t && t.status !== "open" ? "done" : undefined }, t?.id);
  // (to /todos, not to the page's number: /todos shows it in this account — and offers its plugin when it isn't on)
  return Response.redirect(prefixedUrl(`/todos${q ? `?${q}` : ""}`, request.url), 307);
}
