"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { agentsBoardIntroSeenAction, makeAgentsBoardAction } from "../agents-board-actions";

/** The agents board made (the setup step, when there is none yet). */
export function MakeAgentsBoardButton() {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn btn-primary btn-sm"
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        start(async () => {
          const r = await makeAgentsBoardAction();
          toast(r.ok ? (r.message ?? t("Done.")) : (r.error ?? t("Didn't work.")), { tone: r.ok ? "ok" : "error", ms: 9000 });
          if (r.ok) router.refresh();
        })
      }
    >
      🤖 {t("Make the agents board")}
    </button>
  );
}

/** "Got it" on Today's card about the agents board: it goes. */
export function AgentsBoardSeenButton() {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="text-xs text-zinc-500 hover:underline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await agentsBoardIntroSeenAction();
          router.refresh();
        })
      }
    >
      {t("Got it")}
    </button>
  );
}
