/** The groups System → Prompts has (a folder each) — Zeff's prompts and the plugins' (manifest `prompts`). Client-safe. */
export const PROMPT_GROUPS = ["Todos & Lage", "Mail", "Knowledge", "Notes", "Documents", "People", "Workspace", "Agents board", "LLM & Workers"] as const;
export type PromptGroup = (typeof PROMPT_GROUPS)[number];
