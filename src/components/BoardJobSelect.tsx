"use client";

import { useEffect, useState, useTransition } from "react";
import { setBoardJobAction } from "@/plugins/jira/server-actions";
import { useT } from "@/components/I18nProvider";

/**
 * A board's default job. Its own state, saved on change — not a form that submits itself: React resets a form after its action, and the
 * select then jumped back to what the page was drawn with (a job just picked looked as if it couldn't be picked).
 */
export function BoardJobSelect({
  boardId,
  jobs,
  current,
  boardName,
}: {
  boardId: number;
  /** For its name (a select in a table row). */
  boardName: string;
  jobs: { number: string; name: string }[];
  current: string | null;
}) {
  const t = useT();
  const [value, setValue] = useState(current ?? "");
  const [pending, start] = useTransition();
  // (the page drawn again with another value — a sync, another tab: that one)
  useEffect(() => setValue(current ?? ""), [current]);
  return (
    <select
      name="jobNumber"
      value={value}
      disabled={pending}
      aria-busy={pending || undefined}
      aria-label={`${t("Default job")} – ${boardName}`}
      className="input py-1 text-xs"
      onChange={(e) => {
        const v = e.target.value;
        setValue(v);
        const fd = new FormData();
        fd.set("boardId", String(boardId));
        fd.set("jobNumber", v);
        start(() => setBoardJobAction(fd));
      }}
    >
      <option value="">— {t("no default")} —</option>
      {jobs.map((j) => (
        <option key={j.number} value={j.number}>
          {j.number} — {j.name}
        </option>
      ))}
    </select>
  );
}
