import { t } from "@/lib/i18n/server";
import type { ReviewAction, ReviewSource } from "@/lib/review/point";
import { dailyBatch } from "@/lib/trust/store";
import { proposedClaims, proposedLinks, staleClaims } from "./graph";
import { dateKindLabels, dateText } from "./shared";
import { listPeople, proposedDates } from "./store";
import { linkText, peopleTool, type PeopleTool } from "./tools";
import { localDay } from "@/lib/dates";
import { peopleHome, personHrefs } from "@/plugins/workspace/people-database";

/**
 * What People has you confirm, for the review queue (the names that may be one person are proposals: ./proposals): what the AI read about
 * people (claims, links), confirmed claims whose time is up ("still true?") and the dates found. A button does
 * what the People overview's does — through its tools, so an accepted name is read back like there.
 */

const verdict = (yes = t("Right"), no = t("Wrong")): ReviewAction[] => [{ id: "yes", label: yes, primary: true }, { id: "no", label: no }];
/**
 * The people's pages in the people database (/personen/<id> only redirects there), read once for a whole list (at its first item): one person's page alone
 * reads every row of the people database — once per item made the review slow (hundreds of rows, dozens of items).
 */
function profiles(): (personId: number) => string {
  let hrefs: Record<number, string> | null = null;
  let home = "";
  return (personId) => {
    // (read at the first item: an empty list reads nothing)
    if (!hrefs) {
      hrefs = personHrefs();
      home = peopleHome();
    }
    return hrefs[personId] ?? home;
  };
}

/** The tool a button runs: yes or no, nothing else. */
function decide(action: string, yes: PeopleTool, no: PeopleTool): Promise<{ message?: string }> {
  if (action !== "yes" && action !== "no") throw new Error(t("Unknown action: {action}", { action }));
  return peopleTool(action === "yes" ? yes : no);
}
const said = async (r: Promise<{ message?: string }>) => (await r).message;

const BUILTIN_REVIEW: ReviewSource[] = [
  {
    id: "people-claim",
    get label() {
      return t("What the AI read about people");
    },
    list: () => {
      const profile = profiles();
      return proposedClaims()
        .filter((c) => c.kind !== "commitment" || !c.doneAt)
        .map((c) => ({ id: String(c.id), title: `${c.personName}: ${c.text}`, detail: c.evidence || undefined, confidence: c.confidence, href: profile(c.personId), actions: verdict() }));
    },
    act: (id, action) => said(decide(action, { tool: "claim", id: Number(id), action: "confirm" }, { tool: "claim", id: Number(id), action: "reject" })),
  },
  {
    id: "people-link",
    get label() {
      return t("Who is connected to what");
    },
    list: () => {
      const names = new Map(listPeople().map((p) => [p.id, p.name]));
      const profile = profiles();
      return proposedLinks().map((l) => ({
        id: String(l.id),
        title: `${l.personName} ${linkText(l, (id) => names.get(id) ?? "?")}`,
        detail: l.evidence || undefined,
        confidence: l.confidence,
        href: profile(l.personId),
        actions: verdict(),
      }));
    },
    act: (id, action) => said(decide(action, { tool: "link", id: Number(id), action: "confirm" }, { tool: "link", id: Number(id), action: "reject" })),
  },
  {
    id: "people-stale",
    get label() {
      return t("Still true?");
    },
    // A few a day (not all at once).
    list: () => {
      const profile = profiles();
      return dailyBatch("people-stale", staleClaims(), (c) => String(c.id)).map((c) => ({ id: String(c.id), title: `${c.personName}: ${c.text}`, detail: c.evidence || undefined, href: profile(c.personId), actions: verdict(t("Still true"), t("Outdated")) }));
    },
    act: (id, action) => said(decide(action, { tool: "claim", id: Number(id), action: "recheck" }, { tool: "claim", id: Number(id), action: "reject" })),
  },
  {
    id: "people-date",
    get label() {
      return t("Dates found — are they right?");
    },
    list: () => {
      const kinds = dateKindLabels(t);
      const profile = profiles();
      return proposedDates().map((d) => ({
        id: String(d.id),
        title: `${d.personName} — ${d.kind === "other" ? d.label || t("Date") : kinds[d.kind]}: ${dateText(d)}`,
        detail: d.sourceText || undefined,
        href: profile(d.personId),
        actions: verdict(),
      }));
    },
    act: (id, action) => said(decide(action, { tool: "dateConfirm", id: Number(id) }, { tool: "dateDelete", id: Number(id) })),
  },
  {
    id: "people-followup",
    get label() {
      return t("Follow up?");
    },
    list: async () => {
      const profile = profiles();
      return (await import("./away")).followUps(localDay()).map((c) => ({
        id: String(c.id),
        title: `${c.personName}: ${c.text}`,
        detail: c.due ? t("Due {date} — not kept yet", { date: c.due }) : t("Promised a week ago or more — not kept yet"),
        href: profile(c.personId),
        actions: verdict(t("Follow up"), t("Not needed")),
      }));
    },
    act: async (id, action) => {
      if (action !== "yes" && action !== "no") throw new Error(t("Unknown action: {action}", { action }));
      return (await (await import("./away")).decideFollowUp(Number(id), action === "yes")).message;
    },
  },
];

/** The built-in's own sources, standing aside for the port's (the port reads them through `people.review-list` / `people.review-act`: use `BUILTIN_REVIEW`). */
export const PEOPLE_REVIEW: ReviewSource[] = BUILTIN_REVIEW.map((s) => ({
  ...s,
  get label() {
    return s.label;
  },
  list: async () => ((await (await import("./port-state")).portDeclares("reviewSources")) ? [] : s.list()),
}));
export const PEOPLE_REVIEW_OWN: ReviewSource[] = BUILTIN_REVIEW;
