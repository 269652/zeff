import { formatDate, formatHours } from "@/lib/format";
import { t } from "@/lib/i18n/server";
import type { PastWeeksDue } from "@/lib/monthly";

/** Shared by the month and the week view (month-data.ts, week-data.ts): the "Due in past weeks" card. */

export type Tone = "plain" | "good" | "warn" | "bad";

/** A status card's sign by its tone (cross: hours missing, info: a heads-up, check: all booked). */
export function statusMark(tone: string): string {
  return ({ bad: "cross", warn: "info", good: "check" } as Record<string, string>)[tone] ?? "";
}

export type PastWeeksCard = {
  value: string;
  sub: string;
  tone: Tone;
  mark: string;
  weeks: { key: string; label: string; missing: boolean; title: string }[];
};

/** The card's figures and words from the completed weeks' due hours (a verdict only unfiltered). */
export function pastWeeksCard(due: PastWeeksDue): PastWeeksCard {
  const since = formatDate(due.fromIso, { weekday: false });
  const shortDays = due.weeks.reduce((a, w) => a + w.shortDays.length, 0);
  const noPast = due.filtered || due.weeks.length === 0;
  const status: { tone: Tone; caption: string } | null = noPast
    ? null
    : due.missing > 0
      ? { tone: "bad", caption: shortDays === 1 ? t("1 day short since {since}", { since }) : t("{n} days short since {since}", { n: shortDays, since }) }
      : { tone: "good", caption: t("All booked since {since}", { since }) };
  return {
    value: noPast ? "–" : `${formatHours(due.missing)} h`,
    sub: status ? status.caption : due.filtered ? t("Not shown while filtered") : t("No past weeks yet"),
    tone: status?.tone ?? "plain",
    mark: status ? statusMark(status.tone) : "",
    weeks: noPast
      ? []
      : due.weeks.map((w) => ({
          key: w.key,
          label: `${t("W{week}", { week: w.week })}${w.missing > 0 ? ` −${formatHours(w.missing)}` : ""}`,
          missing: w.missing > 0,
          title:
            w.missing > 0
              ? t("Week {week}: {hours} h missing — {days}", { week: w.week, hours: formatHours(w.missing), days: w.shortDays.map((d) => `${formatDate(d.date)} −${formatHours(d.gap)}`).join(", ") })
              : t("Week {week}: {booked} of {target} h booked", { week: w.week, booked: formatHours(w.booked), target: formatHours(w.target) }),
        })),
  };
}
