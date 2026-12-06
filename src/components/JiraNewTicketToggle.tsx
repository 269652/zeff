"use client";

import { useEffect, useState, useTransition } from "react";
import { setNewTicketPrefAction } from "@/plugins/jira/server-actions";

/** One "New tickets" setting on Settings → Jira: flips at once, saved behind. */
export function JiraNewTicketToggle({ pref, on, label, hint }: { pref: string; on: boolean; label: string; hint: string }) {
  const [value, setValue] = useState(on);
  const [pending, start] = useTransition();
  useEffect(() => setValue(on), [on]);
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input
        type="checkbox"
        checked={value}
        aria-busy={pending}
        onChange={(e) => {
          const v = e.target.checked;
          setValue(v);
          start(async () => {
            try {
              await setNewTicketPrefAction(pref, v);
            } catch {
              setValue(!v);
            }
          });
        }}
        className="mt-0.5 size-4 cursor-pointer accent-indigo-600"
      />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-xs text-zinc-500">{hint}</span>
      </span>
    </label>
  );
}
