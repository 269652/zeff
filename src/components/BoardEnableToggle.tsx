"use client";

import { useEffect, useState, useTransition } from "react";
import { setBoardEnabledAction } from "@/plugins/jira/server-actions";
import { useT } from "@/components/I18nProvider";

/** Whether a board is synced. Its own state, saved on change (a self-submitting form was reset by React after its action and jumped back). */
export function BoardEnableToggle({ boardId, enabled }: { boardId: number; enabled: boolean }) {
  const t = useT();
  const [on, setOn] = useState(enabled);
  const [pending, start] = useTransition();
  useEffect(() => setOn(enabled), [enabled]);
  return (
    <input
      type="checkbox"
      name="enabled"
      checked={on}
      disabled={pending}
      onChange={(e) => {
        const v = e.target.checked;
        setOn(v);
        const fd = new FormData();
        fd.set("boardId", String(boardId));
        if (v) fd.set("enabled", "on");
        start(() => setBoardEnabledAction(fd));
      }}
      className="size-4 cursor-pointer accent-indigo-600"
      aria-label={t("Sync this board and feed its tickets to the dropdown")}
    />
  );
}
