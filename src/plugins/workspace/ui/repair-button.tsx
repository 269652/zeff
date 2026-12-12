"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/Toaster";
import { useT } from "@/components/I18nProvider";
import { askWorkspace } from "./chat-client";
import { ChangeCard } from "./change-card";

/**
 * "Repair with the AI" for a part that went wrong — a flow, a plugin's function, an installed app. The Workspace assistant gets what is
 * wrong and how to find it (the tools to read, try and save it; the versions to go back to when a change broke it), works it through,
 * and says what it did — under its answer the change card: what it changed, line by line, and one button that takes it back. Nothing
 * happens by itself: it is a click, as for a view's template and a widget. (A problem Zeff kept — lib/problems — has its own 🩹:
 * components/problems/FixButton.)
 */
export function RepairButton({ request, pageId, label, className, onDone }: { request: string; pageId?: number; label?: string; className?: string; onDone?: () => void }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ reply: string; undoId: number | null } | null>(null);
  return (
    <div className="space-y-2">
      <button
        type="button"
        className={className ?? "btn btn-sm"}
        disabled={busy}
        aria-busy={!!busy || undefined}
        title={t("The Workspace assistant looks for what is wrong, repairs it and tells you what it did")}
        onClick={async () => {
          setBusy(true);
          setOut(null);
          const r = await askWorkspace([{ role: "user", text: request }], pageId);
          setBusy(false);
          if (!r.ok) return void toast(r.error, { tone: "error", ms: 15000 });
          setOut({ reply: r.reply || t("Done."), undoId: r.undoId ?? null });
          if (onDone) onDone();
          else router.refresh();
        }}
      >
        {busy ? t("The AI is on it …") : `🩹 ${label ?? t("Repair with the AI")}`}
      </button>
      {out && (
        <div className="space-y-2 rounded-md border border-zinc-200 p-2 text-sm dark:border-zinc-800">
          <p className="whitespace-pre-wrap">{out.reply}</p>
          {out.undoId ? <ChangeCard undoId={out.undoId} open={false} /> : <p className="text-xs text-zinc-500">{t("Nothing was changed.")}</p>}
        </div>
      )}
    </div>
  );
}
