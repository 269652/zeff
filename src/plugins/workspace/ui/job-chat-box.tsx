"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Markdown, MarkdownWords } from "@/components/Markdown";
import { toast } from "@/components/Toaster";
import { jobChatAction, sendJobChatAction } from "../actions";
import type { ChatEntry } from "../job-chat";
import { WS_CHANGED } from "./ChatPanel";
import { RefText } from "./ref-text";
import { pollWhileVisible } from "@/lib/poll-visible";

/** The words of an answer: tickets, todos, merge requests and people named in them as links with their cards. */
const withRefs = (text: string) => <RefText text={text} />;

/** Three dots that bounce one after another: someone is writing. */
function Typing() {
  return (
    <span className="inline-flex items-end gap-0.5" aria-hidden>
      {[0, 150, 300].map((d) => (
        <span key={d} className="size-1.5 animate-bounce rounded-full bg-violet-400 dark:bg-violet-500" style={{ animationDelay: `${d}ms`, animationDuration: "900ms" }} />
      ))}
    </span>
  );
}

/** Seconds since `at`, counting up while it is shown. */
function Since({ at }: { at: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const every = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(every);
  }, []);
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  return <span className="tabular-nums">{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</span>;
}

/**
 * The chat on a job: ask about it — answered in seconds from the ticket, the reports and the branch's changes (a worker looks in the code
 * when you ask it to) — or tell its worker to do something, by default without the checkers, straight back to you. What you send shows at
 * once; while an answer comes, the dots move, the seconds count, and a worker's newest step shows.
 */
export function JobChat({ rowId }: { rowId: number }) {
  const t = useT();
  const [chat, setChat] = useState<ChatEntry[]>([]);
  const [pending, setPending] = useState<ChatEntry[]>([]);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"ask" | "work">("ask");
  // (which checkers check an instruction's round: none — straight back to you — by default)
  const [checks, setChecks] = useState<"all" | "last" | "none">("none");
  const skip = checks === "none";
  const list = useRef<HTMLOListElement>(null);
  const pendingSeq = useRef(0); // (a message not yet answered gets a negative id of its own — no clock)

  const load = useCallback(async () => {
    const r = await jobChatAction(rowId);
    if (r.ok) {
      setChat(r.chat);
      // (what you sent is in the server's list now: the copy shown meanwhile goes)
      setPending((p) => p.filter((x) => !r.chat.some((c) => c.text === x.text && c.mode === x.mode && Date.parse(c.at) >= Date.parse(x.at) - 5000)));
    }
  }, [rowId]);
  const shown = [...chat, ...pending];
  const working = shown.some((x) => x.status === "working");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the messages are fetched when the box appears
    void load();
    if (!working) return;
    // (a quick answer comes in seconds: asked often while one is out)
    // (only in the tab in view)
    return pollWhileVisible(() => void load(), 1500);
  }, [load, working]);
  // (to the newest message: one sent, an answer come)
  const lastKey = `${shown.length}:${chat.map((x) => x.status).join()}`;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [lastKey]);

  const send = async (v: { text: string; mode: "ask" | "work"; skip?: boolean; checks?: "all" | "last" | "none"; deep?: boolean }) => {
    const body = v.text.trim();
    if (!body) return;
    // At once: in the chat, the box empty — back if the server says no.
    const mine: ChatEntry = { id: -(++pendingSeq.current), at: new Date().toISOString(), mode: v.mode, text: body, skip: !!v.skip, ...(v.checks === "last" ? { checks: "last" as const } : {}), run: null, answer: null, status: "working", quick: v.mode === "ask" && !v.deep };
    setPending((p) => [...p, mine]);
    if (!v.deep) setText("");
    const r = await sendJobChatAction(rowId, { ...v, text: body });
    if (!r.ok) {
      setPending((p) => p.filter((x) => x.id !== mine.id));
      if (!v.deep) setText(body);
      return void toast(r.error, { tone: "error" });
    }
    await load();
    window.dispatchEvent(new Event(WS_CHANGED));
  };

  return (
    <div className="rounded-xl bg-white p-3 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800" data-job-chat>
      <div className="mb-2 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">💬 {t("Chat")}</div>
      {!!shown.length && (
        <MarkdownWords.Provider value={withRefs}>
        <ol ref={list} className="mb-2 max-h-96 space-y-2 overflow-y-auto pr-1">
          {shown.map((x) => (
            <li key={x.id} className="zeff-chat-in space-y-1 text-sm">
              {x.feedback !== undefined ? (
                <div className="rounded-lg bg-amber-50 px-2.5 py-1.5 ring-1 ring-amber-200 dark:bg-amber-950/30 dark:ring-amber-900">
                  <div className="text-[11px] font-medium tracking-wide text-amber-800 uppercase dark:text-amber-300">↩ {t("Question from the agent — answered")}</div>
                  <div className="mt-0.5 text-xs whitespace-pre-wrap [overflow-wrap:anywhere] text-zinc-600 dark:text-zinc-300">{x.feedback || t("(a question)")}</div>
                  <div className="mt-1 rounded bg-violet-50 px-2 py-1 whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-violet-950/40">
                    <RefText text={x.text} />
                  </div>
                </div>
              ) : (
              <>
              <div className={`ml-8 rounded-lg bg-violet-50 px-2.5 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-violet-950/40 ${x.id < 0 ? "opacity-80" : ""}`}>
                <RefText text={x.text} />
              </div>
              <div className="mr-8 rounded-lg bg-zinc-50 px-2.5 py-1.5 [overflow-wrap:anywhere] dark:bg-zinc-900">
                {x.status === "working" ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                    <Typing />
                    <span>{x.mode === "ask" ? (x.quick ? t("Answering …") : t("A worker looks in the code …")) : t("The worker is on it …")}</span>
                    <span className="text-zinc-400">
                      <Since at={x.at} />
                    </span>
                    {x.progress && (
                      <span className="w-full truncate font-mono text-[11px] text-zinc-400" title={x.progress}>
                        ↳ {x.progress}
                      </span>
                    )}
                  </div>
                ) : x.mode === "ask" ? (
                  <>
                    <Markdown text={x.answer ?? ""} className={x.status === "failed" ? "text-rose-700 dark:text-rose-400" : ""} />
                    {x.quick && (
                      <button
                        type="button"
                        className={`mt-1 cursor-pointer text-[11px] hover:underline ${x.needsCode ? "font-medium text-violet-700 dark:text-violet-300" : "text-zinc-400"}`}
                        onClick={() => void send({ text: x.text, mode: "ask", deep: true })}
                        title={t("A worker reads the code in the job's folder and answers — takes a few minutes")}
                      >
                        🔎 {x.needsCode ? t("Look in the code for a sure answer") : t("Look in the code")}
                      </button>
                    )}
                  </>
                ) : (
                  <span className="text-xs text-zinc-500">
                    {x.status === "done" ? t("Done — see the result.") : t("The worker failed.")} {x.skip ? t("Without Code Review and QA.") : x.checks === "last" ? t("Only QA follows.") : t("Code Review and QA follow.")}
                  </span>
                )}
                {x.run && <div className="text-[11px] text-zinc-400">W-{x.run}</div>}
              </div>
              </>
              )}
            </li>
          ))}
        </ol>
        </MarkdownWords.Provider>
      )}
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
        <div className="flex gap-1" role="group" aria-label={t("Kind of message")}>
          {(["ask", "work"] as const).map((m) => (
            <button key={m} type="button" className={`btn btn-sm ${mode === m ? "btn-primary" : ""}`} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === "ask" ? `❓ ${t("Question")}` : `🛠 ${t("Instruction")}`}
            </button>
          ))}
        </div>
        {mode === "work" && (
          <select className="input py-0.5 text-xs" value={checks} aria-label={t("Afterwards")} onChange={(e) => setChecks(e.target.value as "all" | "last" | "none")}>
            <option value="none">{t("Skip Code Review and QA")}</option>
            <option value="last">{t("Only QA afterwards (skip Code Review)")}</option>
            <option value="all">{t("Code Review and QA afterwards")}</option>
          </select>
        )}
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send({ text, mode, skip, checks });
        }}
        rows={2}
        aria-label={t("Message")}
        placeholder={mode === "ask" ? t("Ask about this ticket …") : t("What should the worker do?")}
        className="w-full resize-y rounded-lg bg-zinc-50 p-2 text-sm outline-none focus:ring-2 focus:ring-violet-300 dark:bg-zinc-900 dark:focus:ring-violet-800"
      />
      <div className="mt-1 flex justify-end">
        <button type="button" className="btn btn-primary btn-sm" disabled={!text.trim()} onClick={() => void send({ text, mode, skip, checks })} title="Ctrl+Enter">
          {t("Send")}
        </button>
      </div>
    </div>
  );
}
