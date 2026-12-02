import { reviewSources } from "@/lib/review/point";
import { proposalSources } from "@/lib/proposals/point";
import { PEOPLE_PROPOSALS } from "./proposals";
import { correlationSeries } from "@/lib/series/series-point";
import { workspaceSources } from "@/plugins/workspace/source-point";
import { workspaceWidgets } from "@/plugins/workspace/widget-point";
import { rowBadgeSources } from "@/plugins/workspace/row-badge-point";
import { PEOPLE_ROW_BADGES } from "./badges";
import { PEOPLE_SERIES } from "./pulse-insights";
import { PEOPLE_REVIEW } from "./review";
import { PEOPLE_WIDGETS } from "./widgets";
import { PERSON_WIDGETS } from "./widgets-person";
import { PERSON_DETAIL_WIDGETS } from "./widgets-person-more";
import { PEOPLE_FORMULAS } from "./formulas";
import { workspaceFormulaFunctions } from "@/plugins/workspace/formula-point";
import { PEOPLE_SOURCE } from "./workspace-source";
import "./todo-settle"; // (a promise kept when its todo is done)
import "./flow-actions"; // (people.names, people.accounts for lambdas and flows)
import { refCardProviders } from "@/lib/refs/point";
import { PERSON_REF_CARD } from "./ref-card";
import { notificationItems, type NotificationItem } from "@/lib/plugin-kit/notification-items";

/** What People registers for other plugins (loaded through plugins/contributions): its profiles as a source of the Workspace's pipelines. */
workspaceSources.contribute("people", [PEOPLE_SOURCE]);
workspaceWidgets.contribute("people", [...PEOPLE_WIDGETS, ...PERSON_WIDGETS, ...PERSON_DETAIL_WIDGETS]);
// A person's row in the tree: their open todos, overdue promises and unread messages as its badge (Personen adds them up).
rowBadgeSources.contribute("people", [PEOPLE_ROW_BADGES]);
// Its formula functions: Personen(@Freunde), Kreis(@Chris) — and who @Chris or @Familie is for the others' (Schulden(@Freunde)).
workspaceFormulaFunctions.contribute("people", PEOPLE_FORMULAS);
/** … and what it has you confirm, for the review queue. */
reviewSources.contribute("people", PEOPLE_REVIEW);
// … its proposals (the names that may be one person), decided through the one store's decide() (@/lib/proposals).
proposalSources.contribute("people", PEOPLE_PROPOSALS);
// The days with the people you are most in touch with, as daily series for the Correlations (a journal's mood with them and without).
correlationSeries.contribute("people", [PEOPLE_SERIES]);
// A person named in a text: their hover card.
refCardProviders.contribute("people", [PERSON_REF_CARD]);
// … and your people's days and what was promised as desktop notifications: once when the reminder starts, once on the day.
notificationItems.contribute("people", async (): Promise<NotificationItem[]> => {
  const { upcoming } = await import("./store");
  const { personHref } = await import("@/plugins/workspace/people-database");
  const { inDaysText, upcomingTitle } = await import("./shared");
  const { openCommitments } = await import("./graph");
  const { localDay } = await import("@/lib/dates");
  const { t } = await import("@/lib/i18n/server");
  const now = new Date();
  const items: NotificationItem[] = [];
  for (const u of upcoming({ withinReminder: true }))
    items.push({
      id: `person-date:${u.date.id}:${u.on}:${u.inDays === 0 ? "today" : "soon"}`,
      title: u.inDays === 0 ? t("Today: {what}", { what: upcomingTitle(u, t) }) : `${upcomingTitle(u, t)} ${inDaysText(u.inDays, u.on, t)}`,
      body: u.date.kind === "birthday" ? t("Don't forget to congratulate.") : u.date.label || "",
      href: personHref(u.person.id),
      at: now.toISOString(),
    });
  const day = localDay(now);
  for (const c of openCommitments().filter((x) => x.due && x.due <= day).slice(0, 5))
    items.push({
      id: `commitment:${c.id}:${day}`,
      title: c.direction === "mine" ? t("You owe {name}: due {due}", { name: c.personName, due: c.due }) : t("{name} owes you: due {due}", { name: c.personName, due: c.due }),
      body: c.text.slice(0, 200),
      href: personHref(c.personId),
      at: now.toISOString(),
    });
  return items;
});
