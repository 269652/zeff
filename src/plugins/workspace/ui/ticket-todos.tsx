"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { ExpandableSource } from "@/components/SourceBadge";
import { onLiveChange } from "@/lib/live-events";
import type { TicketTodo } from "../ticket-workbench";
import { postJson } from "./job/post-json";
import { WS_CHANGED } from "./ws-events";

type Read = { key: string | null; todos: TicketTodo[]; closed: number };

/**
 * Your todos on a ticket, all together (ticket-workbench.ts → ticketTodos): open first, each unfolding into what it came from — the
 * Teams message, the mail, the comment — and your notes on it. The same a worker on the ticket is given (brief.ts). The closed ones folded.
 * Read again when todos or the Workspace change, and when you come back to the tab.
 */
export function TicketTodos({ rowId, Box }: { rowId: number; Box: (p: { title: string; count?: number; children: React.ReactNode; open?: boolean }) => React.ReactNode }) {
  const t = useT();
  const [data, setData] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const loading = useRef(false);
  const again = useRef(false);
  const load = useCallback(async () => {
    // (one read at a time — asked again meanwhile: once more after it)
    if (loading.current) return void (again.current = true);
    loading.current = true;
    try {
      do {
        again.current = false;
        const r = await postJson<Read>("/api/workspace/read", { what: "ticket-todos", rowId }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
        if (r.ok) {
          setData({ key: r.key, todos: r.todos, closed: r.closed });
          setError("");
        } else setError(r.error);
      } while (again.current);
    } finally {
      loading.current = false;
    }
  }, [rowId]);
  useEffect(() => {
    void load();
    let soon: ReturnType<typeof setTimeout> | null = null;
    const later = () => {
      if (!soon) soon = setTimeout(() => ((soon = null), document.visibilityState !== "hidden" && void load()), 500);
    };
    const off = onLiveChange((topic) => {
      if (topic === "todos" || topic === "workspace") later();
    });
    const seen = () => document.visibilityState === "visible" && later();
    window.addEventListener(WS_CHANGED, later);
    document.addEventListener("visibilitychange", seen);
    return () => {
      if (soon) clearTimeout(soon);
      off();
      window.removeEventListener(WS_CHANGED, later);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [load]);

  if (error && !data) return <p className="text-xs text-red-600">{error}</p>;
  if (!data?.key) return null;
  const open = data.todos.filter((x) => x.todo.status === "open");
  const closed = data.todos.filter((x) => x.todo.status !== "open");
  if (!open.length && !closed.length) return null;
  const item = (x: TicketTodo) => <ExpandableSource key={x.todo.id} entity={{ source: "todo", todo: x.todo, from: x.from }} />;
  return (
    <Box title={`☑ ${t("Todos on {key}", { key: data.key })}`} count={open.length}>
      <div className="space-y-1.5" data-ticket-todos>
        {open.length ? open.map(item) : <p className="text-xs text-zinc-500">{t("No open todos.")}</p>}
        <p className="text-xs text-zinc-500">{t("The agents working on this ticket get the open ones with where they came from.")}</p>
        {closed.length > 0 && (
          <div>
            <button type="button" aria-expanded={showClosed} onClick={() => setShowClosed((v) => !v)} className="text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
              {showClosed ? "▾" : "▸"} {data.closed > closed.length ? t("Closed ({shown} of {count})", { shown: closed.length, count: data.closed }) : t("Closed ({count})", { count: closed.length })}
            </button>
            {showClosed && <div className="mt-1.5 space-y-1.5">{closed.map(item)}</div>}
          </div>
        )}
      </div>
    </Box>
  );
}
