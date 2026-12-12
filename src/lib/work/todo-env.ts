/**
 * Environment variables a todo's worker gets besides Zeff's — the logins of a test system for an agent that checks there, so its
 * commands and tests read them (process.env) instead of carrying them. Held in this server's memory only (never in the database, a run's
 * record or a log); gone after a day or a restart — the agent is told the logins in its instruction as well. Server only.
 */

const DAY = 24 * 3600_000;
type Held = { env: Record<string, string>; at: number };
const g = globalThis as { __zeffTodoEnv?: Map<string, Held> };
const held = (g.__zeffTodoEnv ??= new Map());
const keyOf = (account: string, todoId: number) => `${account}|${todoId}`;

/** What the worker of this todo gets (replaces what it had). Names: letters, digits, _ — values as given. */
export function setTodoEnv(account: string, todoId: number, env: Record<string, string | null | undefined>): void {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (/^[A-Z_][A-Z0-9_]*$/.test(k) && typeof v === "string" && v) clean[k] = v;
  for (const [k, v] of held) if (Date.now() - v.at > DAY) held.delete(k);
  if (Object.keys(clean).length) held.set(keyOf(account, todoId), { env: clean, at: Date.now() });
  else held.delete(keyOf(account, todoId));
}

export function todoEnv(account: string, todoId: number): Record<string, string> {
  const h = held.get(keyOf(account, todoId));
  return h && Date.now() - h.at <= DAY ? h.env : {};
}
