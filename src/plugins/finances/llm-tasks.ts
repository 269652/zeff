import type { T } from "@/lib/i18n/shared";

/** The AI tasks Finances has Zeff run (llm plugin: each its own backend and model). Client-safe; found through llm-tasks.generated.ts. */
export const FINANCES_LLM_TASKS = (t: T) =>
  [{ plugin: "finances", id: "claim-check", label: t("Claim check"), what: t("Reads new letters about money owed (a collection agency, a reminder) and compares what they claim with the debts app — a todo with an action when they differ.") }] as const;
