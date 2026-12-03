"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Markdown } from "@/components/Markdown";
import { toast } from "@/components/Toaster";
import { jobChatAction, sendJobChatAction } from "../actions";
import type { ChatEntry } from "../job-chat";
import { WS_CHANGED } from "./ChatPanel";

/** The chat on a job: ask about it, or tell its worker to do something — by default without the checkers, straight back to you. */
export function JobChat({ rowId }: { rowId: number }) {
  const t = useT();
  const [chat, setChat] = useState<ChatEntry[]>([]);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"ask" | "work">("ask");
  const [skip, setSkip] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await jobChatAction(rowId);
    if (r.ok) setChat(r.chat);
  }, [rowId]);
  const working = chat.some((x) => x.status === "working");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the messages are fetched when the box appears
    void load();
    if (!working) return;
    const every = setInterval(() => void load(), 5000);
    return () => clearInterval(every);
  }, [load, working]);

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const r = await sendJobChatAction(rowId, { text, mode, skip });
    setBusy(false);
    if (!r.ok) return void toast(r.error, { tone: "error" });
    setText("");
    await load();
    window.dispatchEvent(new Event(WS_CHANGED));
  };

  return (
    <div className="rounded-xl bg-white p-3 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-zinc-800" data-job-chat>
      <div className="mb-2 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">💬 {t("Chat")}</div>
      {!!chat.length && (
        <ol className="mb-2 max-h-96 space-y-2 overflow-y-auto pr-1">
          {chat.map((x) => (
            <li key={x.id} className="space-y-1 text-sm">
              <div className="ml-8 rounded-lg bg-violet-50 px-2.5 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-violet-950/40">{x.text}</div>
              <div className="mr-8 rounded-lg bg-zinc-50 px-2.5 py-1.5 [overflow-wrap:anywhere] dark:bg-zinc-900">
                {x.mode === "ask" ? (
                  x.answer !== null ? (
                    <Markdown text={x.answer} className={x.status === "failed" ? "text-rose-700 dark:text-rose-400" : ""} />
                  ) : (
                    <span className="text-zinc-400">{t("Looking it up …")}</span>
                  )
                ) : (
                  <span className="text-xs text-zinc-500">
                    {x.status === "working" ? t("The worker is on it …") : x.status === "done" ? t("Done — see the result.") : t("The worker failed.")} {x.skip ? t("Without Code Review and QA.") : t("Code Review and QA follow.")}
                  </span>
                )}
                {x.run && <div className="text-[11px] text-zinc-400">W-{x.run}</div>}
              </div>
            </li>
          ))}
        </ol>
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
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
            {t("Skip Code Review and QA")}
          </label>
        )}
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
        }}
        rows={2}
        aria-label={t("Message")}
        placeholder={mode === "ask" ? t("Ask about this ticket …") : t("What should the worker do?")}
        className="w-full resize-y rounded-lg bg-zinc-50 p-2 text-sm outline-none focus:ring-2 focus:ring-violet-300 dark:bg-zinc-900 dark:focus:ring-violet-800"
      />
      <div className="mt-1 flex justify-end">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !text.trim()} aria-busy={busy || undefined} onClick={() => void send()} title="Ctrl+Enter">
          {t("Send")}
        </button>
      </div>
    </div>
  );
}
