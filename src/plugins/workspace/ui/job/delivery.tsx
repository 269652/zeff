"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { cleanupJobAction, proposeJobDeliveryAction } from "../../actions/pages";
import type { JobPanel as JobPanelData } from "../../jobs";
import { AskAgain, Notice, NoticeTitle, BODY } from "./notice";
import { postJson } from "./post-json";
import { SuggestedActions } from "../suggested";
import { notifyChanged } from "./use-job-act";
import { useReach, type Reach } from "./use-reach";

/**
 * The open merge request given to a teammate. The colleagues are fetched quietly when the card shows (the first answer takes a while, then
 * it is kept) — the click only opens the list; your choice shows at once and is confirmed in the background.
 */
export function MrAssignee({ rowId, project, iid }: { rowId: number; project: string; iid: number }) {
  const t = useT();
  const [members, setMembers] = useState<{ id: number; name: string }[] | null>(null);
  const [has, setHas] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(true);
  type Answer = { assignees: { id: number; name: string }[]; members: { id: number; name: string }[] };
  useEffect(() => {
    let live = true;
    void postJson<Answer>("/api/workspace/mr-assign", { project, iid }, t("No answer from Zeff.")).then((r) => {
      if (!live) return;
      setAsking(false);
      if (r.ok) {
        setMembers(r.members);
        setHas(r.assignees.map((a) => a.name).join(", "));
      }
    });
    return () => {
      live = false;
    };
  }, [project, iid, t]);
  const choose = async (userId: number) => {
    const who = members?.find((m) => m.id === userId)?.name ?? "";
    const before = has;
    setOpen(false);
    setBusy(true);
    setHas(who);
    const r = await postJson<Answer & { messageDraftError?: string }>("/api/workspace/mr-assign", { project, iid, userId, rowId }, t("No answer from Zeff."));
    setBusy(false);
    if (!r.ok) {
      setHas(before);
      return toast(r.error, { tone: "error" });
    }
    setHas(r.assignees.map((a) => a.name).join(", ") || who);
    toast(
      r.messageDraftError
        ? t("Merge request assigned, but the Teams draft couldn't be added: {error}", { error: r.messageDraftError })
        : t("Merge request assigned — a Teams message draft is ready under Suggested actions."),
      { tone: r.messageDraftError ? "error" : "ok" },
    );
    notifyChanged();
  };
  if (open && members)
    return (
      <select className="input !w-auto !py-0.5 text-xs" autoFocus defaultValue="" aria-label={t("Assignee")} onChange={(e) => void choose(Number(e.target.value))} onBlur={() => setOpen(false)}>
        <option value="" disabled>
          {has ? t("Assigned: {name} — change to …", { name: has }) : t("Assign to …")}
        </option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    );
  return (
    <button type="button" className="btn btn-sm" disabled={busy || asking || !members} aria-busy={busy || asking || undefined} onClick={() => setOpen(true)} title={asking ? t("Reading the colleagues from GitLab …") : t("Assign the merge request to a teammate")}>
      👤 {has || t("Assign MR")}
    </button>
  );
}

/** A line with its addresses as links (what a delivery step did: the merge request's, the ticket's). */
export function Linked({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s)]+)/g);
  return (
    <>
      {parts.map((x, i) =>
        /^https?:\/\//.test(x) ? (
          <a key={i} href={x} target="_blank" rel="noreferrer" className="underline">
            {x.replace(/^https?:\/\/[^/]+/, "").slice(0, 60) || x} ↗
          </a>
        ) : (
          <span key={i}>{x}</span>
        ),
      )}
    </>
  );
}

/** What a step does while it runs — a push waits for the repo's git hooks, so it says so. */
const RUNNING: Record<string, string> = { "git-push": "Pushing … (the repo's git hooks run first)", "gitlab-open-mr": "Opening the merge request …", "gitlab-merge": "Merging …", "git-merge-main": "Merging …", "jira-report": "Reporting on Jira …", "gitlab-resolve": "Resolving …" };

/**
 * The delivery's steps as buttons, one group per branch (an earlier branch's apart, marked; the job's branch now first) — the report for
 * the Jira ticket last, ready once the merge request is merged. The step at work turns and says what it does.
 */
export function DeliverySteps({ rowId, d, jira, busy, running, held = false, onRun }: { rowId: number; d: NonNullable<JobPanelData["delivery"]>; jira?: JobPanelData["jira"]; busy: boolean; running: number | null; /** Changes not committed: no push until they are. */ held?: boolean; onRun: (ats: number[]) => void }) {
  const t = useT();
  // (a push only when its remote answers — GitLab, GitHub, Bitbucket …: asked when the box opens, kept a minute on the server)
  // (push, open the merge request, merge: each needs the remote's host)
  const REMOTE = ["git-push", "gitlab-open-mr", "gitlab-merge"];
  const pushes = d.ops.some((o) => REMOTE.includes(o.type));
  const {
    reach: remote,
    asking,
    down: unreachable,
    pending,
    ask,
  } = useReach(
    useCallback(async (again: boolean) => {
      const r = await postJson<{ remote: Reach | null }>("/api/workspace/job-remote", { rowId, again });
      return r.ok ? r.remote : { ok: false, host: null, error: r.error };
    }, [rowId]),
    pushes,
  );
  const groups = new Map<string, typeof d.ops>();
  for (const o of d.ops) {
    const key = o.type === "jira-report" ? "~jira" : (o.branch ?? "");
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const branches = [...groups.keys()].filter((k) => k && k !== "~jira");
  const several = branches.length > 1;
  const order = [...groups.keys()].sort((x, y) => (x === "~jira" ? 1 : y === "~jira" ? -1 : x === d.current ? -1 : y === d.current ? 1 : 0));
  const label = (o: (typeof d.ops)[number]) =>
    o.type === "git-push" ? `⬆ ${t("Push")}` : o.type === "gitlab-open-mr" ? `⎇ ${t("Open MR")}` : o.type === "gitlab-merge" ? `⎇ ${t("Merge")}` : o.type === "git-merge-main" ? `⎇ ${t("Merge into main")}` : o.type === "jira-report" ? `🎫 ${o.label}` : o.label;
  // (the one step to do next — the first of the job's branch, not one waiting for the merge — is the primary button)
  const next = order.flatMap((key) => (several && key !== "~jira" && !!d.current && key !== d.current ? [] : groups.get(key)!)).find((o) => !(o.type === "jira-report" && !jira?.merged))?.at;
  return (
    <div className="space-y-1.5">
      {pending && (
        <Notice tone="zinc" size="xs" className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
          <span>⏳ {t("Asking the remote … push and merge wait for its answer")}</span>
        </Notice>
      )}
      {unreachable && (
        <Notice tone="red" size="xs" className="flex flex-wrap items-center gap-1.5 text-red-800 dark:text-red-300">
          <span>⚠ {t("{host} doesn't answer — no push, no merge request until it does", { host: remote?.host ?? "origin" })}</span>
          {remote?.error && (
            <span className="truncate opacity-80" title={remote.error}>
              ({remote.error})
            </span>
          )}
          <AskAgain asking={asking} onClick={() => void ask(true)} label={t("Ask again")} busyLabel={t("asking …")} />
        </Notice>
      )}
      {order.map((key) => {
        const ops = groups.get(key)!;
        const old = several && key !== "~jira" && !!d.current && key !== d.current;
        return (
          <div key={key || "-"} className={old ? "rounded border border-dashed border-zinc-300 p-1.5 opacity-70 dark:border-zinc-700" : ""}>
            {key !== "~jira" && key && several && (
              <div className="mb-1 truncate text-[11px] text-zinc-500" title={key}>
                ⎇ {key} {key === d.current ? <span className="font-medium text-indigo-700 dark:text-indigo-300">· {t("the job's branch now")}</span> : old ? `· ${t("an earlier branch")}` : ""}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {ops.filter((o, i) => o.type !== "gitlab-resolve" || ops.findIndex((x) => x.type === "gitlab-resolve") === i).map((o) => {
                // (all the comments to resolve are one button — one wait, not one per comment)
                const resolves = o.type === "gitlab-resolve" ? ops.filter((x) => x.type === "gitlab-resolve") : [];
                const ats = resolves.length ? resolves.map((x) => x.at) : [o.at];
                const waitsForMerge = o.type === "jira-report" && !jira?.merged;
                const primary = o.at === next;
                const offline = REMOTE.includes(o.type) && (unreachable || pending);
                const blocked = offline || (o.type === "git-push" && (held || d.ops.some((x) => x.at < o.at && x.type === "git-merge-main")));
                const caption = resolves.length > 1 ? `✓ ${t("Resolve all")} (${resolves.length})` : label(o);
                return (
                  <button
                    key={o.at}
                    type="button"
                    className={`btn btn-sm ${primary ? "btn-primary" : ""}`}
                    disabled={busy || blocked}
                    aria-busy={ats.includes(running ?? -1) || undefined}
                    title={offline && unreachable ? t("{host} doesn't answer — not until it does", { host: remote?.host ?? "origin" }) : offline ? t("Asking the remote …") : blocked && held ? t("Not everything is committed — clean up first") : waitsForMerge ? t("Usually once the merge request is merged: {what}", { what: o.label }) : resolves.length > 1 ? resolves.map((x) => x.label).join(" · ") : o.label}
                    onClick={() => onRun(ats)}
                  >
                    {/* (the turning ring: the button's own while it is busy — globals.css) */}
                    {ats.includes(running ?? -1) ? t(RUNNING[o.type] ?? "Running …") : caption}
                  </button>
                );
              })}
              {groups.get(key)!.some((o) => o.type === "jira-report") && (
                <span className="text-[11px] text-zinc-500">{jira?.merged ? t("MR merged — ready") : t("waits for the merged MR")}{jira?.shots.length ? ` · ${t("{n} screenshot(s)", { n: jira.shots.length })}` : ` · ${t("no screenshots yet")}`}</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Changes on the job's branch that aren't committed: the push waits. "Clean up" sends its agent once more — it commits what belongs to the
 * work, drops leftovers, and comes straight back (no Code Review, no QA). At once: the card says it is at it.
 */
export function Uncommitted({ rowId, files }: { rowId: number; files: string[] }) {
  const t = useT();
  const [sent, setSent] = useState(false);
  const go = async () => {
    setSent(true);
    toast(t("The agent cleans up — straight back to you, without Code Review and QA."), { tone: "ok" });
    const r = await cleanupJobAction(rowId);
    if (!r.ok) {
      setSent(false);
      return toast(r.error ?? t("That didn't work."), { tone: "error" });
    }
    notifyChanged();
  };
  return (
    <Notice tone="amber" size="sm">
      <NoticeTitle tone="amber" className={BODY.amber}>⚠ {t("{n} changed file(s) not committed — no push until they are", { n: files.length })}</NoticeTitle>
      <ul className="mt-0.5 list-inside list-disc text-amber-800 dark:text-amber-300">
        {files.slice(0, 6).map((f) => (
          <li key={f} className="truncate font-mono" title={f}>
            {f}
          </li>
        ))}
        {files.length > 6 && <li>… {t("{n} more", { n: files.length - 6 })}</li>}
      </ul>
      <button type="button" disabled={sent} aria-busy={sent || undefined} onClick={() => void go()} className="btn btn-sm mt-1.5 border-amber-600 bg-amber-600 text-white hover:bg-amber-700 dark:border-amber-600 dark:bg-amber-600 dark:text-white dark:hover:bg-amber-700">
        {sent ? t("The agent is cleaning up …") : `🧹 ${t("Clean up with the agent (skips Code Review and QA)")}`}
      </button>
    </Notice>
  );
}

/**
 * The branch's new commits pushed from where it says they aren't: the delivery proposed (push, and the merge request's step after) and its
 * push run at once, in the background — the card shows it on its way, then pushed.
 */
function PushNow({ rowId, n }: { rowId: number; n: number }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const push = async () => {
    setBusy(true);
    const p = await proposeJobDeliveryAction(rowId);
    if (!p.ok) toast(p.error, { tone: "error" });
    else if (p.pushAt < 0) toast(t("Delivery proposed."), { tone: "ok" });
    else {
      const r = await postJson("/api/workspace/job-deliver", { rowId, only: [p.pushAt], expect: { todoId: p.todoId, type: "git-push" }, background: true });
      if (!r.ok) toast(r.error, { tone: "error" });
      else toast(t("Pushing … the card shows when it is there."), { tone: "ok" });
    }
    setBusy(false);
    notifyChanged();
  };
  return (
    <button type="button" className="btn btn-primary btn-sm ml-auto !py-0" disabled={busy} aria-busy={busy || undefined} onClick={() => void push()} title={t("Push the {n} new commit(s) to GitLab", { n })}>
      {busy ? t("Pushing …") : `⬆ ${t("Push")}`}
    </button>
  );
}

/**
 * Where the delivery stands, always said: the branch (pushed or not) and the merge request (its number, its state, its approvals) — and
 * right below, the row's suggested actions (the Teams draft for the one the merge request was given to, the AI's): a click each.
 */
export function WhereItStands({ rowId, panel }: { rowId: number; panel: JobPanelData }) {
  const t = useT();
  const g = panel.git;
  const mr = panel.links?.mr;
  const suggested = panel.suggested ? <SuggestedActions rowId={rowId} value={panel.suggested} onDone={notifyChanged} /> : null;
  if (!g && !mr) return suggested;
  const pushed = g ? g.onRemote && g.ahead === 0 : !!panel.links?.branch;
  const row = "flex min-w-0 items-center gap-1.5";
  // (commits not on GitLab and no open step that pushes them — a delivery dismissed, or none yet: Push right here)
  const pushOpen = panel.delivery?.status === "open" && panel.delivery.ops.some((o) => o.type === "git-push");
  const pushHere = !!g?.onRemote && g.ahead > 0 && !pushOpen;
  return (
    <>
    <div className="space-y-0.5 rounded bg-zinc-50 px-1.5 py-1 text-[11px] ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">
      <div className={row}>
        <span aria-hidden>{pushed ? "✓" : g?.onRemote ? "⬆" : "○"}</span>
        <span className={pushed ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
          {pushed ? t("Branch pushed") : g?.onRemote ? t("{n} commit(s) not pushed yet", { n: g.ahead }) : t("Branch not on GitLab yet")}
        </span>
        {pushHere && <PushNow rowId={rowId} n={g!.ahead} />}
        {(g?.branch ?? panel.links?.branch?.name) && (
          panel.links?.branch?.url ? (
            <a className="truncate font-mono text-zinc-500 underline" href={panel.links.branch.url} target="_blank" rel="noreferrer">{g?.branch ?? panel.links.branch.name}</a>
          ) : (
            <span className="truncate font-mono text-zinc-500">{g?.branch}</span>
          )
        )}
        {g?.sha && (
          <span className="shrink-0 text-zinc-500" title={g.at ? new Date(g.at).toLocaleString() : undefined}>
            <span className="font-mono">{g.sha}</span>
            {g.at ? ` · ${new Date(g.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
          </span>
        )}
      </div>
      <div className={row}>
        <span aria-hidden>{mr ? (/merged/i.test(mr.state ?? "") ? "✓" : "⎇") : "○"}</span>
        {mr ? (
          <>
            <span className={/merged/i.test(mr.state ?? "") ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-700 dark:text-zinc-200"}>{t("Merge request")}</span>
            <a className="font-medium text-indigo-600 underline dark:text-indigo-400" href={mr.url} target="_blank" rel="noreferrer">{mr.label} ↗</a>
            {mr.state && <span className="truncate text-zinc-500">{mr.state}</span>}
            {panel.mrPipeline && !panel.mrPipeline.merged && (
              <span className="ml-auto shrink-0">
                <MrAssignee key={panel.mrPipeline.iid} rowId={rowId} project={panel.mrPipeline.project} iid={panel.mrPipeline.iid} />
              </span>
            )}
          </>
        ) : (
          <span className="text-zinc-500">{t("No merge request yet")}</span>
        )}
      </div>
    </div>
    {suggested}
    </>
  );
}
