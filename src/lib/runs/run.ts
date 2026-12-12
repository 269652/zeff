import { aiChoice, runAi } from "@/lib/ai";
import { ABORTED, throwIfAborted, withAbort } from "@/lib/abort";
import { inThisAccount } from "@/db/accounts";
import { AI_PROVIDER_INFO } from "@/lib/ai/shared";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import { collectBoard } from "./collect";
import { answerOpenQuestions } from "./questions";
import { BOARD_RESULT_SCHEMA, isAttention, TICKET_ACTION_TYPES, type BoardResult, type BoardTicket } from "./shared";
import { closeTodosOfDoneTickets, reconcileTodos } from "../todos/store";
import { finishRun, getBoardSettings, lastGoodRun, startRun } from "./store";
import { accountFlag, setAccountFlag } from "@/lib/sync/account-flags";
import { localDay } from "@/lib/dates";
import { createHash } from "node:crypto";
import { getPref, setPref } from "@/lib/prefs";
import { financesThere } from "@/lib/finances/there";

/** What a run is doing right now — one at a time per account (each runs its own; kept across the server's module copies: lib/sync/account-flags.ts). */
type BoardRunNow = { id: number; phase: "sync" | "jira" | "ai" | "saving" | "mailtodos" | "mails" | "notetodos" | "notes" | "calendarmatch" | "calendartodos" | "documents" | "docrelations" | "knowledge" | "people" | "briefingdb" | "autoactions"; since: number; provider: string };

/** The run going on in this server, and its step — null when none is. */
export const boardRunState = () => accountFlag<BoardRunNow>("__zeffBoardRun") ?? null;

/** Claude's answer, held to the tickets it was given: each once, known attention, todos with text. */
export function cleanResult(r: BoardResult, tickets: BoardTicket[]): BoardResult {
  const analyzed = new Set(tickets.filter((t) => t.analyzed).map((t) => t.key));
  const left = new Set(tickets.filter((t) => t.left).map((t) => t.key));
  const seen = new Set<string>();
  return {
    lede: String(r.lede ?? "").trim(),
    tickets: (r.tickets ?? [])
      .map((t) => ({ ...t, key: String(t.key ?? "").trim().toUpperCase() }))
      .filter((t) => analyzed.has(t.key) && !seen.has(t.key) && seen.add(t.key))
      .map((t) => ({
        key: t.key,
        attention: isAttention(t.attention) ? t.attention : "ready",
        lead: String(t.lead ?? "").trim(),
        summary: String(t.summary ?? "").trim(),
        happened: (t.happened ?? []).filter((h) => h?.what).slice(0, 8),
        todos: (t.todos ?? []).filter((d) => d?.text?.trim()),
        resolved: (t.resolved ?? []).filter((d) => Number.isInteger(d?.id)),
        flags: (t.flags ?? []).filter(Boolean).slice(0, 5),
        branchKnowledge: (t.branchKnowledge ?? [])
          .filter((b) => b && String(b.text ?? "").trim())
          .slice(0, 4)
          .map((b) => ({ kind: b.kind === "rule" ? ("rule" as const) : ("change" as const), text: String(b.text).trim().slice(0, 300), ...(/^(teams|jira-comment|mail):./.test(String(b.ref ?? "").trim()) ? { ref: String(b.ref).trim() } : {}) })),
        questions: (t.questions ?? [])
          .filter((x) => x && String(x.q ?? "").trim())
          .slice(0, 5)
          .map((x) => ({
            q: String(x.q).trim().slice(0, 200),
            ...(String(x.a ?? "").trim() ? { a: String(x.a).trim().slice(0, 1500) } : {}),
            ...(String(x.search ?? "").trim() ? { search: String(x.search).trim().slice(0, 120) } : {}),
          })),
        actions: (t.actions ?? [])
          .filter(
            (a) =>
              a &&
              (TICKET_ACTION_TYPES as readonly string[]).includes(a.type) &&
              String(a.label ?? "").trim() &&
              (a.type === "transition" ? !!a.to?.trim() : a.type === "assign" ? !!a.assignee?.trim() : !!a.comment?.trim()),
          )
          .slice(0, 3)
          .map((a) => ({
            type: a.type,
            label: String(a.label).trim().slice(0, 80),
            ...(a.to ? { to: String(a.to).trim() } : {}),
            ...(a.assignee ? { assignee: String(a.assignee).trim() } : {}),
            ...(a.comment ? { comment: String(a.comment).trim().slice(0, 8000) } : {}),
            why: String(a.why ?? "").trim().slice(0, 300),
          })),
      })),
    left: (r.left ?? []).map((l) => ({ key: String(l.key ?? "").trim().toUpperCase(), note: String(l.note ?? "").trim() })).filter((l) => left.has(l.key) && l.note),
  };
}

/**
 * What a briefing is made from, as a fingerprint: its prompt without the line about the run before (its time and lede change with every
 * run), and the AI that reads it. The same fingerprint as the last run's: nothing new to brief on — that Lage is kept, no AI call.
 */
const LAGE_INPUT = "runs.lageInput";
export function lageFingerprint(prompt: string, ai: string): string {
  const steady = prompt.split("\n").filter((l) => !/^(Letzter Lauf: |Es gab noch keinen Lauf\.)/.test(l)).join("\n");
  return createHash("sha1").update(ai).update("\u0000").update(steady).digest("hex");
}
/** The last run's Lage when it was made from the same (and is still the last good one). */
function sameAsLast(fingerprint: string, before: number): import("./shared").BoardRunView | null {
  const was = getPref<{ hash: string; run: number } | null>(LAGE_INPUT, null);
  if (!was || was.hash !== fingerprint) return null;
  const last = lastGoodRun(before);
  return last && last.id === was.run && last.result ? last : null;
}

/** Meine Lage's pipeline with its AI steps (where Jira briefing is on and it exists) — after a run without the AI that was going on. */
async function briefingDatabaseRun(): Promise<void> {
  const { isInstalled } = await import("@/plugins/state");
  if (!isInstalled("jira-lage")) return;
  const dbId = (await import("@/plugins/jira-lage/to-workspace")).briefingDatabase();
  if (!dbId) return;
  const { startPipeline } = await import("@/plugins/workspace/pipeline");
  let run = startPipeline(dbId, { ai: true });
  if (!run.started) {
    await run.done;
    run = startPipeline(dbId, { ai: true });
  }
  const r = await run.done;
  if (!r.ok) throw new Error(r.error ?? "the pipeline failed");
}

/**
 * Start a run in the background: read the tickets (with what Zeff knows), go through the AI
 * provider chosen on the Settings page (Claude Code or Copilot CLI), keep its answer and take in
 * its todos. Answers at once — the page follows the run.
 */
export function startBoardRun(opts: { syncJira?: boolean } = {}): { ok: boolean; message: string } {
  // Kept in the account it was started in — whichever is switched to while it runs.
  return inThisAccount(() => {
    if (accountFlag<BoardRunNow>("__zeffBoardRun")) return { ok: false, message: t("A briefing run is already running.") };
    const s = getBoardSettings();
    const ai = aiChoice();
    const provider = AI_PROVIDER_INFO[ai.provider].label;
    const id = startRun(s.jql, `${provider}${ai.model ? ` · ${ai.model}` : ""}`);
    const t0 = Date.now();
    setAccountFlag("__zeffBoardRun", { id, phase: opts.syncJira ? "sync" : "jira", since: t0, provider });
    // Stoppable (its button, the Sync menu): the sync, the AI, the step it's on — ended.
    const stop = new AbortController();
    setAccountFlag("__zeffBoardRunStop", stop);
    void withAbort(stop, async () => {
      // The Lage kept (ok): a later step stopped or failing doesn't make the run an error.
      let kept = false;
      try {
        // By hand: what the Auswerten settings say is synced first (Jira, Teams, the mails …) — only
        // when its last sync is older than set; a failed sync doesn't stop the run.
        if (opts.syncJira) {
          const { syncAndWait, syncOverview, presyncSteps } = await import("@/lib/sync/registry");
          const { getContextPrefs } = await import("./context-prefs");
          const { PRESYNC_ORDER } = await import("./context-prefs-shared");
          const pre = getContextPrefs().presync;
          const last = new Map(syncOverview().steps.map((s) => [s.key, s.lastAt]));
          const stale = (key: string) => !pre.numbers.maxAge || !last.get(key as never) || Date.now() - new Date(last.get(key as never)!).getTime() > pre.numbers.maxAge * 60000;
          // …and whichever of them isn't well (failing, stale, silent): synced again, however recent its last run — a repair
          // before the AI reads it (what is still wrong after it goes into the prompt, below).
          const unwell = new Set((await (await import("./lage-gaps")).sourceGaps(PRESYNC_ORDER)).map((h) => h.key));
          // (each source by the step that syncs it now — Zeff's own, or the plugin's flow that stands for it: WhatsApp, the mails as plugins)
          for (const key of PRESYNC_ORDER) {
            if (!pre.sources[key]) continue;
            for (const step of presyncSteps(key)) if (stale(step) || unwell.has(key)) await syncAndWait(step).catch(() => null);
          }
          setAccountFlag("__zeffBoardRun", { id, phase: "jira", since: t0, provider });
        }
        // No tickets to brief on in this account (neither Jira nor Kanban there — a private one): no Ticket-Lage at all — straight to the
        // reviews of the mails, messages, notes, appointments and documents below.
        const { isInstalled } = await import("@/plugins/state");
        const ticketSources = isInstalled("jira") || isInstalled("jira-lage") || isInstalled("kanban") || isInstalled("boards");
        // The sources it reads that still aren't well: said in the prompt and under the lede.
        const { PRESYNC_ORDER: lageSources } = await import("./context-prefs-shared");
        const gaps = ticketSources ? await (await import("./lage-gaps")).sourceGaps(lageSources) : [];
        const { tickets, prompt, doneLeft, fromCache } = ticketSources ? await collectBoard(s.jql, lastGoodRun(id), { maxChars: ai.maxPrompt, gaps }) : { tickets: [], prompt: "", doneLeft: [], fromCache: null };
        const fingerprint = lageFingerprint(prompt, `${ai.provider}:${ai.model ?? ""}`);
        if (!ticketSources) {
          finishRun(id, { status: "ok", tickets: [], result: { lede: "No tickets here (Jira and Kanban are off) — the todos come from your mails, messages, notes, appointments and documents.", tickets: [], left: [] }, durationMs: Date.now() - t0 });
          kept = true;
        } else if (!tickets.some((t) => t.analyzed)) {
          // No tickets: no Lage — the mails and WhatsApp messages are still gone through for todos (below).
          finishRun(id, { status: "ok", tickets, result: { lede: "No open tickets to brief on.", tickets: [], left: [] }, durationMs: Date.now() - t0 });
          kept = true;
        } else if (!fromCache && sameAsLast(fingerprint, id)) {
          // Nothing new since the last run (the same tickets, comments, chats, mails — the same AI): its Lage is kept, the AI isn't asked again.
          const last = sameAsLast(fingerprint, id)!;
          const result: BoardResult = { ...last.result! };
          if (gaps.length) result.gaps = gaps.map((h) => ({ key: h.key, label: h.label, state: h.state, href: h.href }));
          else delete result.gaps;
          closeTodosOfDoneTickets(doneLeft);
          finishRun(id, { status: "ok", tickets, result, model: last.model ?? null, costUsd: 0, durationMs: Date.now() - t0 });
          setPref(LAGE_INPUT, { hash: fingerprint, run: id });
          console.info(`[boards] run ${id}: nothing new since run ${last.id} — its Lage kept, no AI call`);
          kept = true;
        } else {
          setAccountFlag("__zeffBoardRun", { id, phase: "ai", since: t0, provider });
          const answer = await runAi<BoardResult>(prompt, BOARD_RESULT_SCHEMA, { task: "ticket-lage", maxBudgetUsd: 5, timeoutMs: 15 * 60000 });
          setAccountFlag("__zeffBoardRun", { id, phase: "saving", since: t0, provider });
          const result = cleanResult(answer.output, tickets);
          if (fromCache) result.lede = `⚠ Jira wasn't reachable (${fromCache}) — briefed from Zeff's last copy. ${result.lede}`;
          if (gaps.length) result.gaps = gaps.map((h) => ({ key: h.key, label: h.label, state: h.state, href: h.href }));
          // Questions the context left open: answered from what the knowledge base has on them (looked up now, not given in the prompt).
          await answerOpenQuestions(result).catch((e) => console.error("[boards] answering the questions failed:", errorMessage(e)));
          reconcileTodos(result, id);
          // What the AI read about code changes and branch naming while it wrote the todos: kept as knowledge artifacts (tag branch-naming).
          try {
            (await import("@/lib/work/branch-knowledge")).keepFromBriefing(result.tickets);
          } catch (e) {
            console.error("[boards] keeping the branch knowledge failed:", errorMessage(e));
          }
          closeTodosOfDoneTickets(doneLeft);
          // Merge requests to open, asked for in words: their button (push → open MR), worked out from git.
          try {
            await (await import("../todos/delivery-ops")).attachOpenMrOps();
            await (await import("../todos/delivery-ops")).upgradeOpenMrOps();
            // The review comments a todo stands for: "Resolve" for each thread still open.
            await (await import("../todos/comment-ops")).attachCommentOps();
            // Waiting ones to "Wartet auf andere", joint ones with their "when do you have time?" message.
            (await import("../todos/rules")).applyTodoRules();
          } catch {
            // without buttons, then
          }
          finishRun(id, { status: "ok", tickets, result, model: answer.model, costUsd: answer.costUsd, durationMs: Date.now() - t0 });
          if (!fromCache) setPref(LAGE_INPUT, { hash: fingerprint, run: id });
          kept = true;
        }
        // Meine Lage (the Workspace database): its rows read again and its AI steps run — the Attention and Lage of the
        // tickets new or changed, the summary. The Jira sync runs its pipeline without the AI, so the fields stayed empty.
        if (ticketSources) {
          setAccountFlag("__zeffBoardRun", { id, phase: "briefingdb", since: t0, provider });
          await briefingDatabaseRun().catch((e) => console.error("[boards] Meine Lage:", errorMessage(e)));
        }
        // Then steps of their own (the Lage is there already; the run ends when they're done too):
        // the new mails and WhatsApp messages gone through for todos (a training, a deadline) — then
        // which mails each todo is about (picked by content, with more room for mails).
        const { syncAndWait } = await import("@/lib/sync/registry");
        setAccountFlag("__zeffBoardRun", { id, phase: "mailtodos", since: t0, provider });
        await syncAndWait("mailtodos");
        setAccountFlag("__zeffBoardRun", { id, phase: "mails", since: t0, provider });
        await syncAndWait("relations");
        // Google Keep's extensions (while they're on): the notes gone through for todos, then which
        // notes each todo is about.
        const { stepAvailable } = await import("@/plugins/state");
        if (stepAvailable("notetodos")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "notetodos", since: t0, provider });
          await syncAndWait("notetodos");
        }
        if (stepAvailable("noterelations")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "notes", since: t0, provider });
          await syncAndWait("noterelations");
        }
        // The Calendar's steps: the todos from the appointments of the next days, then which appointments each todo is about.
        if (stepAvailable("calendartodos")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "calendartodos", since: t0, provider });
          await syncAndWait("calendartodos");
        }
        if (stepAvailable("calendarrelations")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "calendarmatch", since: t0, provider });
          await syncAndWait("calendarrelations");
        }
        // The Documents plugin's extensions (while they're on): the documents gone through for todos, then which
        // documents each todo is about.
        // (kept by the built-in, or by its port — documents-ext: its flows documents.review and documents.relate; plugins/documents/port.ts)
        const docs = await import("@/plugins/documents/port");
        if (stepAvailable("doctodos")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "documents", since: t0, provider });
          await syncAndWait("doctodos");
        } else if (docs.documentsPortStep("doctodos")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "documents", since: t0, provider });
          await docs.documentsPortFlows([{ name: "documents.review", input: { runId: id } }]);
        }
        if (stepAvailable("docrelations")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "docrelations", since: t0, provider });
          await syncAndWait("docrelations");
        } else if (docs.documentsPortStep("docrelations")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "docrelations", since: t0, provider });
          await docs.documentsPortFlows([{ name: "documents.relate" }]);
        }
        // Other plugins' readers of the new documents (documents/reviewers.ts — Finances: a letter's claim against its debts) — todos with an action, no change by themselves.
        try {
          if ((await import("@/plugins/state")).isInstalled("documents")) await (await import("@/plugins/documents/reviewers")).runDocumentReviewers();
        } catch (e) {
          console.error("[run] document reviewers", e);
        }
        // The Knowledge plugin's extension: which knowledge pages each todo needs (only those that fit).
        if (stepAvailable("knowledgerel")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "knowledge", since: t0, provider });
          await syncAndWait("knowledgerel");
        }
        // The People plugin: who the names in the todos are (aliases, profiles, merges) — before the actions, which name them.
        if (stepAvailable("peoplenorm")) {
          setAccountFlag("__zeffBoardRun", { id, phase: "people", since: t0, provider });
          await syncAndWait("peoplenorm");
        } else if ((await import("@/plugins/state")).stepTakenByPort("peoplenorm")) {
          // (its port's flow does it: the names matched, what the messages say read, the contacts placed, the summaries — plugins/people-ext)
          setAccountFlag("__zeffBoardRun", { id, phase: "people", since: t0, provider });
          await (await import("@/lib/cases/there")).casesPortFlows(["people.normalize"]);
        }
        // The Cases plugin: the case numbers in what came in (by rule), then the cases with new sources summed up (AI) — a
        // failure there doesn't stop the run.
        // (kept by the built-in, or by its port — cases-ext: its flows cases.detect and cases.summarize; lib/cases/there.ts)
        const keeper = (await import("@/lib/cases/there")).casesKeeper();
        if (keeper) {
          try {
            if (keeper === "builtin") {
              (await import("@/plugins/cases/detect")).detectCases();
              if ((await import("@/plugins/state")).isInstalled("llm")) await (await import("@/plugins/cases/compile")).compileCases();
            } else await (await import("@/lib/cases/there")).casesPortFlows(["cases.detect", "cases.summarize"]);
            (await import("@/lib/todos/attach-payments")).attachPayments();
            // The bank: payments made settle their todos and cases; an instalment ten days late warns.
            const sync = await import("@/lib/bank/sync");
            if (sync.bankConnected()) await sync.syncBank().catch((e) => console.error("[cases] the bank:", errorMessage(e)));
            await (await import("@/lib/bank/statements")).importStatementDocuments();
            await (await import("@/lib/cases/there")).casesAfterBookings(localDay());
            // Your income as the knowledge read it off your statements (it compiles them as a source of its own).
            if ((await import("@/plugins/state")).isInstalled("finances")) await (await import("@/plugins/finances/income")).refreshIncome();
            else if (financesThere()) await (await import("@/lib/cases/there")).casesPortFlows(["finances.refresh-income"]);
          } catch (e) {
            console.error("[cases] after the briefing:", errorMessage(e));
          }
        }
        // A promise of yours to pay, due and with no todo: one (People) — ticked off, it keeps the promise and pays its debt.
        if ((await import("@/plugins/state")).isInstalled("people")) {
          try {
            (await import("@/plugins/people/promise-todos")).promiseTodos();
          } catch (e) {
            console.error("[people] promise todos:", errorMessage(e));
          }
        }
        // One due date: the open todos linked since (a case number found, a promise matched) take theirs from what they hang on.
        try {
          const { listTodos } = await import("../todos/store");
          (await import("../todos/settle")).syncDues(listTodos({ status: "open" }));
        } catch (e) {
          console.error("[todos] due dates:", errorMessage(e));
        }
        throwIfAborted();
        // The duplicates the steps above may have left (and any from before): merged into the oldest, before the actions look at them.
        await syncAndWait("tododupes");
        // Last: the todos without a button get ready actions (with the mails related to them in their context).
        setAccountFlag("__zeffBoardRun", { id, phase: "autoactions", since: t0, provider });
        if ((await import("@/plugins/state")).stepAvailable("autoactions")) await syncAndWait("autoactions");
        else await (await import("@/lib/cases/there")).casesPortFlows(["autoactions.review"]);
      } catch (e) {
        if (!kept) finishRun(id, { status: "error", error: stop.signal.aborted ? ABORTED : errorMessage(e), durationMs: Date.now() - t0 });
        else if (!stop.signal.aborted) console.error("[boards] a step after the Lage failed:", errorMessage(e));
      } finally {
        setAccountFlag("__zeffBoardRun", null);
        if (accountFlag<AbortController>("__zeffBoardRunStop") === stop) setAccountFlag("__zeffBoardRunStop", null);
      }
    });
    return { ok: true, message: t("Briefing started.") };
  });
}


/** Stop the Ticket-Lage's run (and the step it's on). Whether one was running. */
export function stopBoardRun(): boolean {
  const c = accountFlag<AbortController>("__zeffBoardRunStop");
  if (!c) return false;
  c.abort();
  return true;
}
