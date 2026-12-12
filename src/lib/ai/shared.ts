/** The AI providers analyses (like the Todos tab's) can run through — client-safe. */
import { translator, type T as Translate } from "@/lib/i18n/shared";

const en = translator("en");

/** An AI provider's answer: the output (JSON as asked for), the model, what it cost, how long it took. */
/** The tokens an answer used (what the CLI reports; none: it does not say). */
export type AiUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

export type AiAnswer<T> = { output: T; model: string | null; costUsd: number | null; durationMs: number | null; usage?: AiUsage };

export const AI_PROVIDERS = ["claude", "copilot", "codex", "local"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const isAiProvider = (v: unknown): v is AiProvider => (AI_PROVIDERS as readonly unknown[]).includes(v);

/** The providers' names, how they sign in and how to install them — in a language (client: `aiProviderInfo(useT())`). */
export const aiProviderInfo = (t: Translate): Record<AiProvider, { label: string; signIn: string; install: string }> => ({
  claude: {
    label: "Claude Code CLI",
    signIn: t("Signed in like Claude Code itself (your Claude login)."),
    install: t("npm install -g @anthropic-ai/claude-code — then start claude once and sign in."),
  },
  copilot: {
    label: "GitHub Copilot CLI",
    signIn: t("Signed in through copilot → /login (or a GH_TOKEN)."),
    install: t("npm install -g @github/copilot — then start copilot once and run /login."),
  },
  codex: {
    label: "ChatGPT (Codex CLI)",
    signIn: t("Signed in with your ChatGPT account (codex login)."),
    install: t("npm install -g @openai/codex — then run codex login once."),
  },
  local: {
    label: "Local AI",
    signIn: t("No sign-in: the model runs on this computer (Ollama, LM Studio)."),
    install: t("Install Ollama (ollama.com), then ollama pull qwen3:8b — or start LM Studio's server."),
  },
});
/** In English (the labels are names; use aiProviderInfo(t) for the texts). */
export const AI_PROVIDER_INFO = aiProviderInfo(en);

/** Claude's model aliases ("" = the CLI's own), labelled in a language (client: `claudeModels(useT())`). */
export const claudeModels = (t: Translate) =>
  [
    { value: "", label: t("Default (the CLI's)") },
    { value: "opus", label: t("Opus — most thorough") },
    { value: "sonnet", label: t("Sonnet — quick (Boards ≈ 45 s)") },
    { value: "haiku", label: t("Haiku — too slow for Boards") },
  ] as const;
/** In English (or use claudeModels(t)). */
export const CLAUDE_MODELS = claudeModels(en);

/** Copilot model names to suggest (any the CLI knows works; "" = its own default). */
export const COPILOT_MODEL_SUGGESTIONS = ["claude-sonnet-4.5", "claude-haiku-4.5", "gpt-5.4"];

/** A Copilot model id as a name: "gpt-6-luna" → "GPT 6 Luna", "claude-opus-5.5" → "Claude Opus 5.5". */
export const copilotModelName = (id: string) =>
  id
    .split("-")
    .map((p) => (/^(gpt|mai)$/i.test(p) ? p.toUpperCase() : /^[a-z]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p))
    .join(" ");

/** The family a Copilot model belongs to — the dropdown's groups. */
export const copilotModelFamily = (id: string) => (/^claude-/.test(id) ? "Claude" : /^gpt-/.test(id) ? "GPT" : /^gemini-/.test(id) ? "Gemini" : "Other");

export const isClaudeModel = (v: string) => CLAUDE_MODELS.some((m) => m.value === v);

/** A model as this AI names it: Copilot's "claude-sonnet-5.5" is the Claude CLI's "sonnet" — a choice made before a switch still holds. */
export const modelFor = (provider: string, model: string): string => (provider === "claude" ? (/^claude-(opus|sonnet|haiku)-[0-9]+[.][0-9]+$/.exec(model)?.[1] ?? model) : model);

/**
 * Whether this AI can run that model ("": its own default, always). A model chosen for one AI ("mai-code-2" for Copilot) must not go
 * to another after you switch: the Claude CLI takes its aliases and full ids (claude-…-5-5, no dots), the others not Claude's aliases.
 */
export const modelFits = (provider: string, model: string): boolean => {
  if (!model || model === "default") return true;
  if (provider === "claude") return isClaudeModel(model) || /^claude-[a-z0-9-]+$/.test(model.replace(/\[1m\]$/, ""));
  return !isClaudeModel(model);
};
