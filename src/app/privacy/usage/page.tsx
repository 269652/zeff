import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { isDemoAccount } from "@/db/accounts";
import { t } from "@/lib/i18n/server";
import { KEEP_EVENT_DAYS, KEEP_TOTAL_DAYS, recentUses, recordingWanted, usageKept, usageTotals, type UseKind } from "@/lib/usage";
import { isInstalled } from "@/plugins/state";
import { ClearUsageButton, UsageSwitch } from "./UsageControls";

export async function generateMetadata(): Promise<Metadata> {
  return { title: t("What Zeff notes about its use") };
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** A time as a person reads it: "850 ms", "12 s", "4 min", "1.5 h". */
const took = (ms: number | null): string => (ms === null ? "" : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3600_000).toFixed(1)} h`);

/**
 * What Zeff notes about its use (lib/usage, docs/usage.md): the switch, what is noted and what never is, how much is kept, and
 * all of it to read — the most used things of the last 30 days and the last uses as they were noted. Nothing here leaves this PC.
 */
export default async function UsagePage() {
  await connection();
  const demo = isDemoAccount();
  const on = recordingWanted();
  const kept = usageKept();
  const totals = usageTotals({ days: 30, limit: 40 });
  const last = recentUses(50);
  const kinds: Record<UseKind, string> = { page: t("Page"), flow: t("Flow"), lambda: t("Function"), action: t("Button action"), tool: t("Tool (MCP)"), ai: t("AI step"), error: t("Error") };
  // A Workspace page's number says which page it was — its title is read now, for you, and never kept with the use.
  const titles = new Map<string, string>();
  if (isInstalled("workspace")) {
    const { getPage } = await import("@/plugins/workspace/store");
    for (const ref of new Set([...totals, ...last].filter((u) => u.kind === "page" && u.ref && u.name.startsWith("/workspace/")).map((u) => u.ref))) {
      const title = getPage(Number(ref))?.title;
      if (title) titles.set(ref, title);
    }
  }
  const what = (u: { kind: UseKind; name: string; ref: string }) => (
    <>
      <span className="font-mono text-xs">{u.name}</span>
      {u.ref && <span className="text-zinc-500"> #{u.ref}</span>}
      {u.kind === "page" && titles.get(u.ref) && <span className="text-zinc-500"> · {titles.get(u.ref)}</span>}
    </>
  );
  return (
    <div className="page">
      <div className="page-aside">
        <Link href="/privacy" className="text-sm text-zinc-500 hover:underline">
          ← {t("What leaves this PC")}
        </Link>
        <h1 className="text-lg font-semibold">{t("What Zeff notes about its use")}</h1>
        <p className="text-sm text-zinc-500">{t("Zeff notes which of its pages, flows, functions and tools are used, when, how long, and whether something failed — so it can show you what you use and what stands in your way. Only names and counts, kept on this PC in this account, sent nowhere.")}</p>
        <UsageSwitch on={on} demo={demo} />
      </div>

      <div className="space-y-4">
        <section className="card space-y-2 p-4 text-sm">
          <h2 className="text-sm font-semibold text-zinc-500 uppercase">{t("What is noted")}</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>{t("A page you open: its address without what it was opened for (“/workspace/[id]” and the page's number, never its title or text), and how long it was in view.")}</li>
            <li>{t("A flow, a function, a button's action, an AI step that ran: its name, what started it (a click, a view, the clock), how long it took, whether it failed.")}</li>
            <li>{t("A tool an agent or a session of yours called (MCP): its name, how long, whether it failed.")}</li>
            <li>{t("A page or request that failed: its address — nothing of the error.")}</li>
          </ul>
          <p className="text-zinc-500">{t("Never noted: what a page showed, what you typed or searched for, a person's name, anything of a mail, a note, a file or a row — and nothing a flow was given or gave back.")}</p>
        </section>

        <section className="card space-y-2 p-4 text-sm">
          <h2 className="text-sm font-semibold text-zinc-500 uppercase">{t("Kept on this PC")}</h2>
          <p>
            {t("{events} single uses (kept {eventDays} days) and {days} day totals (kept {totalDays} days)", { events: kept.events.toLocaleString(), eventDays: KEEP_EVENT_DAYS, days: kept.days.toLocaleString(), totalDays: KEEP_TOTAL_DAYS })}
            {kept.since ? ` — ${t("since {day}", { day: kept.since })}` : ""}
          </p>
          <p className="text-zinc-500">{t("Who reads it: this page, and a flow or a plugin's function that names the two tables (usage_events and usage_days) in what it may read. An AI sees it only when one of them hands it over — then it is on the list of what went to the AI.")}</p>
          <ClearUsageButton disabled={!kept.events && !kept.days} />
        </section>

        <section className="card space-y-2 p-4 text-sm">
          <h2 className="text-sm font-semibold text-zinc-500 uppercase">{t("Most used in 30 days")}</h2>
          {totals.length ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-500 uppercase">
                  <th className="py-1 font-semibold">{t("What")}</th>
                  <th className="py-1 font-semibold">{t("Kind")}</th>
                  <th className="py-1 text-right font-semibold">{t("Uses")}</th>
                  <th className="py-1 text-right font-semibold">{t("Failed")}</th>
                  <th className="py-1 text-right font-semibold">{t("Time")}</th>
                  <th className="py-1 text-right font-semibold">{t("Last")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {totals.map((u) => (
                  <tr key={`${u.kind}|${u.name}|${u.ref}`}>
                    <td className="py-1 pr-2 break-all">{what(u)}</td>
                    <td className="py-1 pr-2 text-zinc-500">{kinds[u.kind] ?? u.kind}</td>
                    <td className="py-1 text-right tabular-nums">{u.n}</td>
                    <td className={`py-1 text-right tabular-nums ${u.fails ? "text-rose-600 dark:text-rose-400" : "text-zinc-400"}`}>{u.fails}</td>
                    <td className="py-1 text-right text-zinc-500 tabular-nums">{took(u.ms || null)}</td>
                    <td className="py-1 text-right text-zinc-500 tabular-nums">{u.last}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-zinc-500">{on && !demo ? t("Nothing noted yet.") : t("Nothing is noted.")}</p>
          )}
        </section>

        <section className="card space-y-2 p-4 text-sm">
          <h2 className="text-sm font-semibold text-zinc-500 uppercase">{t("The last uses, as noted")}</h2>
          {last.length ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-500 uppercase">
                  <th className="py-1 font-semibold">{t("When")}</th>
                  <th className="py-1 font-semibold">{t("What")}</th>
                  <th className="py-1 font-semibold">{t("Kind")}</th>
                  <th className="py-1 font-semibold">{t("Started by")}</th>
                  <th className="py-1 text-right font-semibold">{t("Time")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {last.map((u) => (
                  <tr key={u.id}>
                    <td className="py-1 pr-2 whitespace-nowrap text-zinc-500 tabular-nums">{when(u.at)}</td>
                    <td className="py-1 pr-2 break-all">
                      {what(u)}
                      {!u.ok && <span className="ml-1 text-rose-600 dark:text-rose-400">{t("failed")}</span>}
                    </td>
                    <td className="py-1 pr-2 text-zinc-500">{kinds[u.kind] ?? u.kind}</td>
                    <td className="py-1 pr-2 text-zinc-500">{u.via}</td>
                    <td className="py-1 text-right text-zinc-500 tabular-nums">{took(u.ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-zinc-500">{on && !demo ? t("Nothing noted yet.") : t("Nothing is noted.")}</p>
          )}
        </section>
      </div>
    </div>
  );
}
