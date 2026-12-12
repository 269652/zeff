"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { Markdown } from "@/components/Markdown";
import { toast } from "@/components/Toaster";
import { fixStateAction, startFixAction } from "../actions";
import type { Fix, FixKind } from "../fix-session";
import { pollWhileVisible } from "@/lib/poll-visible";

/**
 * Beside something that failed: a code session fixes it (fix-session.ts). While it works, `onCheck` is called every few seconds — the
 * place checks its problem again and turns green by itself —, and once more when it has reported.
 */
export function FixIt({ rowId, kind, onCheck }: { rowId: number; kind: FixKind; onCheck?: () => void }) {
  const t = useT();
  const [fix, setFix] = useState<Fix | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useRef(onCheck);
  useEffect(() => {
    check.current = onCheck;
  });
  const load = useCallback(async () => {
    const r = await fixStateAction(rowId, kind);
    if (r.ok) setFix(r.fix);
  }, [rowId, kind]);
  const working = fix?.status === "working";
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- an earlier fix is looked up when the button appears
    void load();
    if (!working) return;
    const end = pollWhileVisible(() => {
      void load();
      check.current?.();
    }, 8000);
    return () => {
      end();
      check.current?.();
    };
  }, [load, working]);

  const start = async () => {
    setBusy(true);
    const r = await startFixAction(rowId, kind);
    setBusy(false);
    if (!r.ok) {
      toast(r.error, { tone: "error" });
      return check.current?.();
    }
    setFix(r.fix);
  };

  return (
    <div className="space-y-1 text-xs" data-fix={kind}>
      {working ? (
        <span className="inline-flex items-center gap-1.5 text-indigo-700 dark:text-indigo-400" role="status">
          <span className="zeff-spinner zeff-spinner-sweep inline-block size-2.5 rounded-full border-2 border-current border-t-transparent" aria-hidden />
          {fix.queued ? t("W-{run} is waiting for a free worker — it hasn't started yet.", { run: fix.run }) : t("W-{run} is fixing it …", { run: fix.run })}
        </span>
      ) : (
        <button type="button" className="btn btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void start()}>
          🔧 {t("Fix with a code session")}
        </button>
      )}
      {fix && !working && fix.said && (
        <details>
          <summary className="cursor-pointer text-zinc-500">{t("What W-{run} reported", { run: fix.run })}</summary>
          <Markdown text={fix.said} className="!text-xs" />
        </details>
      )}
    </div>
  );
}
