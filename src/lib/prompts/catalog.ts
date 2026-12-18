import fs from "node:fs";
import path from "node:path";
import { enabledPlugins } from "@/lib/ext/registry";
import type { ContextStepId } from "@/lib/runs/context-prefs-shared";

/**
 * Every prompt Zeff uses, as the Workspace shows it (System → Prompts → its group): its key (what the code reads it by),
 * its title, what uses it, the plugin it belongs to (none installed: no page), the built-in text (loaded when its page is
 * made or reset), and what the settings had for it before (moved into its page once): a step's own instructions
 * ("Meine Anweisungen", added below the built-in text), or the setting's text itself.
 */
export type PromptEntry = {
  key: string;
  group: string;
  title: string;
  uses: string;
  plugin?: string;
  /** An external plugin's (manifest `prompts`): there while it is on. */
  ext?: string;
  builtIn: () => Promise<string>;
  /** The step whose own instructions go into the page (below the built-in text) — and aren't added on top any more. */
  step?: ContextStepId;
  /** What the settings had (instead of the built-in text) — into the page when it's made. */
  setting?: () => Promise<string>;
  /** The placeholders its text may hold ({{name}}), filled in by the code. */
  vars?: string[];
};

export { PROMPT_GROUPS } from "./groups";

/**
 * Zeff's prompts and the ones the plugins that are on bring (manifest `prompts`: their text a file of theirs — what the page starts
 * with and goes back to), the plugins' after Zeff's; a key Zeff has stays Zeff's. Server only (it reads the plugins' files).
 */
export function allPrompts(): PromptEntry[] {
  const seen = new Set(PROMPTS.map((e) => e.key));
  const theirs: PromptEntry[] = [];
  for (const p of enabledPlugins())
    for (const x of p.manifest.contributes.prompts ?? []) {
      if (seen.has(x.key)) continue;
      seen.add(x.key);
      const file = path.join(p.dir, x.file);
      theirs.push({ key: x.key, group: x.group, title: x.title, uses: x.uses, vars: x.vars, ext: p.id, builtIn: async () => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim() });
    }
  return [...PROMPTS, ...theirs];
}

export const PROMPTS: PromptEntry[] = [
  { key: "ticket-lage", group: "Todos & Lage", title: "Ticket-Lage", uses: "The Ticket-Lage: each ticket's attention, lead, summary, todos", plugin: "todos", step: "lage", builtIn: async () => (await import("@/lib/runs/collect")).INSTRUCTIONS },
  { key: "ticket-questions", group: "Todos & Lage", title: "Questions about tickets", uses: "The answers to the briefing's possible questions", plugin: "todos", builtIn: async () => (await import("@/lib/runs/questions")).INSTRUCTIONS },
  { key: "ticket-chat", group: "Todos & Lage", title: "Ticket chat", uses: "The chat about a ticket", plugin: "todos", builtIn: async () => (await import("@/lib/runs/ticket-chat")).INSTRUCTIONS },
  { key: "recap", group: "Todos & Lage", title: "Day recap", uses: "What you did on a day — for the standup", plugin: "todos", vars: ["me", "date"], builtIn: async () => (await import("@/lib/runs/recap")).RECAP_INSTRUCTIONS },
  { key: "auto-actions", group: "Todos & Lage", title: "Auto-actions", uses: "Actions for the open todos — one click each", plugin: "auto-actions", step: "autoactions", vars: ["me", "today"], builtIn: async () => (await import("@/plugins/auto-actions/review")).INSTRUCTIONS },
  { key: "repeat-text", group: "Todos & Lage", title: "Repeat wording", uses: "The words a repeating todo's next ones carry (a rate without “first”, “now”)", plugin: "todos", builtIn: async () => (await import("@/lib/todos/repeat-text-ai")).INSTRUCTIONS },
  { key: "day-plan", group: "Todos & Lage", title: "Day plan", uses: "Today's todos as time blocks around your appointments (Today → Plan my day)", plugin: "todos", builtIn: async () => (await import("@/lib/heute-plan")).INSTRUCTIONS },
  { key: "calendar-todos", group: "Todos & Lage", title: "Appointments to todos", uses: "Which of today's and tomorrow's appointments give you something to do (a blocker like “Pause” doesn't)", plugin: "calendar", builtIn: async () => (await import("@/lib/calendar/todos")).INSTRUCTIONS },
  { key: "calendar-relations", group: "Todos & Lage", title: "Calendar matching", uses: "Which appointments each open todo is about", plugin: "calendar", builtIn: async () => (await import("@/lib/calendar/relations")).INSTRUCTIONS },
  { key: "reply-draft", group: "Mail", title: "Reply drafts", uses: "Your reply to a mail or chat, drafted", plugin: "todos", step: "replies", vars: ["channel"], builtIn: async () => (await import("@/lib/todos/reply-draft")).INSTRUCTIONS },
  { key: "mail-todos", group: "Mail", title: "Mail review", uses: "Todos from new mails (and WhatsApp chats)", plugin: "todos", step: "mailtodos", builtIn: async () => (await import("@/lib/todos/mail-todos")).INSTRUCTIONS },
  { key: "mail-signal", group: "Mail", title: "Mail review: Signal", uses: "Added to the mail review when Signal chats are among the mails", plugin: "todos", builtIn: async () => (await import("@/lib/todos/mail-todos")).SIGNAL_NOTE },
  { key: "mail-relations", group: "Mail", title: "Mails to todos", uses: "Which mails belong to which open todo", plugin: "todos", step: "relations", builtIn: async () => (await import("@/lib/todos/mail-relations")).INSTRUCTIONS },
  { key: "knowledge-relations", group: "Knowledge", title: "Knowledge to todos", uses: "Which knowledge belongs to which open todo", plugin: "knowledge", step: "knowledge", builtIn: async () => (await import("@/plugins/knowledge/relations")).INSTRUCTIONS },
  {
    key: "repo-pick",
    group: "Knowledge",
    title: "Repo summary: the systems",
    uses: "A repo's summary, first step: the addresses of its systems",
    plugin: "knowledge",
    builtIn: async () => (await import("@/plugins/knowledge/repo-prompt")).DEFAULT_PICK_PROMPT,
    setting: async () => (await import("@/plugins/knowledge/repo-systems-store")).getPickPrompt(),
  },
  { key: "repo-summary", group: "Knowledge", title: "Repo summary: the description", uses: "A repo's summary, second step: its description", plugin: "knowledge", builtIn: async () => (await import("@/plugins/knowledge/repo-systems")).SUMMARY_INSTRUCTIONS },
  { key: "note-review", group: "Notes", title: "Note review", uses: "Todos from your notes (Google Keep, note boards)", plugin: "workspace", builtIn: async () => (await import("@/plugins/keep/note-review")).INSTRUCTIONS },
  { key: "note-relations", group: "Notes", title: "Notes to todos", uses: "Which notes belong to which open todo", plugin: "workspace", builtIn: async () => (await import("@/plugins/keep/note-relations")).INSTRUCTIONS },
  { key: "doc-review", group: "Documents", title: "Document review", uses: "Todos from your documents", plugin: "documents", builtIn: async () => (await import("@/plugins/documents/review-core")).REVIEW_INSTRUCTIONS },
  { key: "doc-relations", group: "Documents", title: "Documents to todos", uses: "Which documents belong to which open todo", plugin: "documents", builtIn: async () => (await import("@/plugins/documents/relations-core")).RELATE_INSTRUCTIONS },
  { key: "people-normalize", group: "People", title: "One identity per person", uses: "People profiles kept to one identity each", plugin: "people", builtIn: async () => (await import("@/plugins/people/normalize")).INSTRUCTIONS },
  { key: "people-import", group: "People", title: "People from your context", uses: "The people you deal with, from the last days", plugin: "people", builtIn: async () => (await import("@/plugins/people/import")).INSTRUCTIONS },
  { key: "people-extract", group: "People", title: "Facts about people", uses: "What new messages say about people", plugin: "people", builtIn: async () => (await import("@/plugins/people/extract")).INSTRUCTIONS },
  { key: "loops-close", group: "People", title: "Open loops: kept?", uses: "Whether a message shows an open promise kept", plugin: "loops", builtIn: async () => (await import("@/plugins/loops/close")).CLOSE_INSTRUCTIONS },
  { key: "people-compile", group: "People", title: "Person overview", uses: "A person's short overview", plugin: "people", builtIn: async () => (await import("@/plugins/people/compile")).INSTRUCTIONS },
  { key: "todo-refresh", group: "Todos & Lage", title: "One todo brought up to date", uses: "A todo re-read after you wrote a note on it", plugin: "todos", vars: ["attachments", "today"], builtIn: async () => (await import("@/lib/todos/refresh")).TODO_REFRESH_INSTRUCTIONS },
  { key: "rag", group: "Todos & Lage", title: "Asking for more context", uses: "Added to the steps that may ask Zeff to search (ticket chat, todo refresh)", builtIn: async () => (await import("@/lib/rag")).RAG_INSTRUCTIONS },
  { key: "people-dates", group: "People", title: "A person's dates", uses: "Birthdays and anniversaries of a person, found", plugin: "people", vars: ["name", "aliases"], builtIn: async () => (await import("@/plugins/people/dates")).PEOPLE_DATES_INSTRUCTIONS },
  { key: "know-summary", group: "People", title: "What you should know", uses: "The few points before a meeting or beside a mail, chat, ticket or person", plugin: "know", vars: ["what"], builtIn: async () => (await import("@/plugins/know/summary")).KNOW_SUMMARY_INSTRUCTIONS },
  { key: "doc-read", group: "Documents", title: "Reading a file", uses: "A file (PDF, image) read into text by the AI", plugin: "documents", vars: ["file"], builtIn: async () => (await import("@/plugins/documents/extract")).DOC_READ_INSTRUCTIONS },
  { key: "worker-rules", group: "LLM & Workers", title: "Worker rules", uses: "Every worker's ground rules (the house rules and the actions come after them)", plugin: "work", vars: ["head", "live", "end"], builtIn: async () => (await import("@/lib/work/brief")).WORKER_RULES },
  { key: "worker-tools", group: "LLM & Workers", title: "Worker tools", uses: "Every worker: the plugins' tools it has, and how it writes itself a tool for a system it works on", plugin: "work", vars: ["servers"], builtIn: async () => (await import("@/lib/work/brief")).WORKER_TOOLS },
  { key: "mcp", group: "LLM & Workers", title: "Agents over MCP", uses: "What an agent connected to Zeff over MCP is told first", builtIn: async () => (await import("@/mcp/server")).INSTRUCTIONS },
  { key: "workspace-agent", group: "Workspace", title: "Workspace assistant", uses: "The assistant in the Workspace's sidebar", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/agent")).INSTRUCTIONS },
  { key: "editor-ai", group: "Workspace", title: "Editor: writing with AI", uses: "Around every ✨ action in the editor", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).EDITOR_AI },
  { key: "editor-summarize", group: "Workspace", title: "Editor: Summarize", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.summarize },
  { key: "editor-continue", group: "Workspace", title: "Editor: Continue writing", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.continue },
  { key: "editor-improve", group: "Workspace", title: "Editor: Improve", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.improve },
  { key: "editor-fix", group: "Workspace", title: "Editor: Fix spelling", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.fix },
  { key: "editor-shorter", group: "Workspace", title: "Editor: Shorter", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.shorter },
  { key: "editor-longer", group: "Workspace", title: "Editor: Longer", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.longer },
  { key: "editor-explain", group: "Workspace", title: "Editor: Explain", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.explain },
  { key: "editor-translate_en", group: "Workspace", title: "Editor: Translate to English", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.translate_en },
  { key: "editor-translate_de", group: "Workspace", title: "Editor: Translate to German", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.translate_de },
  { key: "editor-translate_es", group: "Workspace", title: "Editor: Translate to Spanish", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.translate_es },
  { key: "editor-actions", group: "Workspace", title: "Editor: Action items", uses: "The editor's ✨ menu", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_MODES.actions },
  { key: "ai-review", group: "Workspace", title: "AI review of a database", uses: "The AI fields of a database filled for the rows that changed (pipelines, boards)", plugin: "workspace", vars: ["fields"], builtIn: async () => (await import("@/plugins/workspace/review")).AI_REVIEW },
  { key: "ai-block", group: "Workspace", title: "AI block", uses: "An AI block written on a page", plugin: "workspace", vars: ["instruction", "today"], builtIn: async () => (await import("@/plugins/workspace/ai-block")).AI_BLOCK },
  { key: "widget-make", group: "Workspace", title: "Widget", uses: "A widget the AI builds in a page's block or for the assistant", plugin: "workspace", vars: ["request", "today"], builtIn: async () => (await import("@/plugins/workspace/widget-make")).WIDGET_MAKE },
  { key: "pipeline-summary", group: "Workspace", title: "Pipeline summary", uses: "A pipeline's summary over all rows", plugin: "workspace", vars: ["instruction", "today"], builtIn: async () => (await import("@/plugins/workspace/pipeline")).PIPELINE_SUMMARY },
  { key: "ai-filter", group: "Workspace", title: "AI filter", uses: "A pipeline's AI filter: which rows stay", plugin: "workspace", vars: ["instruction"], builtIn: async () => (await import("@/plugins/workspace/pipeline")).AI_FILTER },
  { key: "row-actions", group: "Workspace", title: "Suggested actions", uses: "A pipeline's AI step that suggests actions for each row", plugin: "workspace", vars: ["instruction"], builtIn: async () => (await import("@/plugins/workspace/pipeline")).ROW_ACTIONS },
  { key: "page-todos", group: "Workspace", title: "Todos from a page", uses: "A page made into your todos", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).PAGE_TODOS },
  { key: "workspace-digest", group: "Workspace", title: "Digest of a source", uses: "A row of a collection boiled down for its dossier", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).WORKSPACE_DIGEST },
  { key: "workspace-dossier", group: "Workspace", title: "Dossier of a collection", uses: "A database's rows compiled into its dossier", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).WORKSPACE_DOSSIER },
  { key: "workspace-sources-ask", group: "Workspace", title: "Ask a collection", uses: "A question answered from a database's rows, naming them", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).WORKSPACE_SOURCES_ASK },
  { key: "workspace-ask", group: "Workspace", title: "Ask the Workspace", uses: "A question answered from your pages", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/prompts")).WORKSPACE_ASK },
  { key: "problem-fix", group: "Workspace", title: "Repairing a problem", uses: "What the assistant is asked when 🩹 is pressed on a problem (a failed flow, function, view, sync, page) — {{problem}} and {{look}} are filled in", plugin: "workspace", vars: ["problem", "look"], builtIn: async () => (await import("@/rsi/repair")).FIX_INSTRUCTIONS },
  { key: "problems-fix", group: "Workspace", title: "Repairing several problems at once", uses: "What the assistant is asked when Fix all is pressed on the Problems page — {{problems}} (each in short) and {{look}} (where to look, by kind) are filled in", plugin: "workspace", vars: ["problems", "look"], builtIn: async () => (await import("@/rsi/repair")).FIX_ALL_INSTRUCTIONS },
  { key: "rsi-improve", group: "Workspace", title: "Building an improvement", uses: "What the assistant is asked when a self-improvement proposal is applied (automate a routine, build a tool for an agent's obstacle, one page for two …) — {{situation}}, {{intent}} and {{rule}} are filled in (src/rsi, docs/rsi.md)", plugin: "workspace", vars: ["situation", "intent", "rule"], builtIn: async () => (await import("@/rsi/engine")).IMPROVE_INSTRUCTIONS },
  { key: "job-rules", group: "Agents board", title: "How the implementer works", uses: "The rules of the agent that implements a job on the agents board (its first round, and every round not from the chat) — {{row}}, {{ticket}}, {{environment}} are filled in", plugin: "workspace", vars: ["row", "ticket", "environment"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_RULES },
  { key: "job-round-rules", group: "Agents board", title: "A round from the chat", uses: "The rules of a round you start from a job's chat (only your instruction is done) — {{row}}, {{checks}}, {{environment}} are filled in", plugin: "workspace", vars: ["row", "checks", "environment"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_ROUND_RULES },
  { key: "job-plan", group: "Agents board", title: "Planning a job", uses: "What the agent is told in the planning step: a plan into the row, nothing changed yet — {{row}} is filled in", plugin: "workspace", vars: ["row"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_PLAN },
  { key: "checker-rules", group: "Agents board", title: "How a checker works", uses: "The rules of every checker on a team (code review, QA …) besides the verdict's words — {{row}}, {{branch}}, {{report}}, {{environment}} are filled in", plugin: "workspace", vars: ["row", "branch", "report", "environment"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).CHECKER_RULES },
  { key: "job-plan-steps", group: "Agents board", title: "The plan's steps", uses: "What the implementer is told about the approved plan's steps (todos on the ticket): tick each off when it is done, name one left out — {{todos}} is filled in", plugin: "workspace", vars: ["todos"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_PLAN_STEPS },
  { key: "job-plan-progress", group: "Agents board", title: "The plan's open steps in a later round", uses: "What the implementer is told below the plan's steps and their state in a later round (another round from the start, sent back, an answer) — {{open}} is filled in", plugin: "workspace", vars: ["open"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_PLAN_PROGRESS },
  { key: "job-plan-open", group: "Agents board", title: "Plan steps still open", uses: "What the implementer is told when its round ended with steps of the plan neither ticked off, reported done nor dismissed (at most twice, then the checkers judge them) — {{steps}}, {{round}}, {{rounds}} are filled in", plugin: "workspace", vars: ["steps", "round", "rounds"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_PLAN_OPEN },
  { key: "job-plan-open-by-you", group: "Agents board", title: "Back to the plan's open steps", uses: "What the implementer is told when you send it back to the steps of the approved plan not ticked off yet (the plan's box) — {{steps}} is filled in", plugin: "workspace", vars: ["steps"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JOB_PLAN_OPEN_BY_YOU },
  { key: "checker-plan-steps", group: "Agents board", title: "Checking the plan's steps", uses: "What a checker is told below the plan's steps and their state when one isn't ticked off: it checks it itself, and one missing without a reason is „ÄNDERUNGEN NÖTIG“", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).CHECKER_PLAN_STEPS },
  { key: "checker-test-guide", group: "Agents board", title: "The test guide", uses: "What the last checker before you writes into „Testanleitung“: how you test it yourself", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).CHECKER_TEST_GUIDE },
  { key: "review-rules", group: "Agents board", title: "Reviewing a merge request", uses: "What a checker is told besides its rules when it reviews a merge request from the team (no implementer: its findings go to the author as a comment) — {{report}} is filled in", plugin: "workspace", vars: ["report"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).REVIEW_RULES },
  { key: "worker-environment", group: "Agents board", title: "Setting up the environment", uses: "How an agent sets up what its worktree lacks (packages, the local dev system) instead of asking — {{environment}} in the rules above", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).WORKER_ENVIRONMENT },
  { key: "checker-environment", group: "Agents board", title: "The checker's test environment", uses: "How the last checker (QA) builds the environment it tests in from the README, the diff, the ticket and the project's own commands — no single instructions needed", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).CHECKER_ENVIRONMENT },
  { key: "worker-checks", group: "Agents board", title: "Targeted checks", uses: "Which tests a round from the chat runs — {{checks}} in its rules", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).WORKER_CHECKS },
  { key: "stage-step-when", group: "Agents board", title: "A step on the test system only when it is asked for", uses: "What an agent step after the merge that runs only when something holds (its „only when“) is told first — {{when}} is the condition; the „Urteil: ENTFÄLLT“ line is the code's", plugin: "workspace", vars: ["when"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).STAGE_STEP_WHEN },
  { key: "stage-step-rules", group: "Agents board", title: "A step on the test system", uses: "The rules of a step after the merge (testing on the test system) besides what Zeff reads from its report (Testlink, Urteil, Zugang fehlt)", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).STAGE_STEP_RULES },
  { key: "cms-test-flow", group: "Agents board", title: "Testing with a CMS", uses: "The order of a test on a CMS (content made in the backend, looked at on the website) — {{signin}} (step 1) and {{content}} (step 2) are filled in", plugin: "workspace", vars: ["signin", "content"], builtIn: async () => (await import("@/plugins/workspace/job-prompts")).CMS_TEST_FLOW },
  { key: "cms-test-content", group: "Agents board", title: "Testing with a CMS: the content", uses: "Step 2 of a CMS test — how the test content is made — when no plugin for that CMS brings its own", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).CMS_TEST_CONTENT },
  { key: "jira-draft", group: "Agents board", title: "Jira draft: the comment", uses: "What a Jira draft step writes when the step has no task of its own", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JIRA_DRAFT },
  { key: "jira-draft-rules", group: "Agents board", title: "Jira draft: how", uses: "The rules of a Jira draft step besides where the draft goes", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).JIRA_DRAFT_RULES },
  { key: "fix-session-rules", group: "Agents board", title: "Repairing a job's setup", uses: "The rules of a session that repairs what keeps a job from running (its environment, an MCP server, a test system)", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/job-prompts")).FIX_SESSION_RULES },
  { key: "feedback-judge", group: "Agents board", title: "Feedback after the merge", uses: "Whether what colleagues said after the merge passes the ticket, sends it back (with the instruction) or says nothing yet", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/after-stages")).FEEDBACK_JUDGE },
  { key: "comment-triage", group: "Agents board", title: "New comments on a ticket", uses: "Whether a new comment on a ticket or its merge request asks the agent for more (and what)", plugin: "workspace", builtIn: async () => (await import("@/plugins/workspace/comment-triage")).JUDGE },
  { key: "ai-field", group: "Workspace", title: "AI field, one row", uses: "An AI field filled for one row by hand", plugin: "workspace", vars: ["field", "instruction"], builtIn: async () => (await import("@/plugins/workspace/prompts")).AI_FIELD },
  {
    key: "llm-instructions",
    group: "LLM & Workers",
    title: "General instructions",
    uses: "In front of every AI task, every worker and agent — they go before the other rules",
    plugin: "llm",
    builtIn: async () => "",
    setting: async () => (await import("@/plugins/llm/settings")).getLlmSettings().instructions,
  },
  {
    key: "llm-context",
    group: "LLM & Workers",
    title: "Context about you",
    uses: "In front of every AI task, every worker and agent",
    plugin: "llm",
    builtIn: async () => "",
    setting: async () => (await import("@/plugins/llm/settings")).getLlmSettings().context,
  },
  {
    key: "work-rules",
    group: "LLM & Workers",
    title: "House rules for every worker",
    uses: "Added to every worker's rules",
    plugin: "work",
    builtIn: async () => "",
    setting: async () => (await import("@/lib/ai")).getAppSettings().workInstructions ?? "",
  },
];
