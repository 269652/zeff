import Link from "next/link";
import { t } from "@/lib/i18n/server";
import { getPref } from "@/lib/prefs";
import type { SetupStep } from "@/lib/setup/steps";
import type { TodayCard } from "@/lib/today/cards";
import { agentsBoard, ensureAgentsBoard, INTRO_SEEN, teamAgentsBoard } from "./agents-board";
import { AgentsBoardSeenButton, MakeAgentsBoardButton } from "./ui/AgentsBoardButtons";

/**
 * The agents board for someone new: the setup's "agents-board" step (the board made when the template is taken, and how a ticket gets
 * to the agents) and Today's card with the same — there until they say they've got it.
 */

/** How a ticket gets to the agents, in four steps. */
function HowItWorks({ compact = false }: { compact?: boolean }) {
  const steps = [
    t("Open a ticket on your team's Jira board in Zeff — in the Workspace, named after the board."),
    t("Press “🤖 Send to the agents”: it lands on the agents board, in “Eingang”."),
    t("Press “▶ Hand it to the agents”: an agent takes it and works on it in its GitLab project."),
    t("In “Zur Prüfung” it waits for you: look at what it did — accept it, or say what to change. A question it has waits in “Rückfrage”."),
  ];
  return (
    <ol className={`list-decimal space-y-1 pl-5 ${compact ? "text-xs" : "text-sm"} text-zinc-600 dark:text-zinc-300`}>
      {steps.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  );
}

export const AGENTS_BOARD_STEP: SetupStep = {
  id: "agents-board",
  label: () => t("Agents board"),
  intro: () => t("Where your team's daily work with the agents happens: a ticket is sent there from Jira, an agent does it, you check it."),
  start: () => void ensureAgentsBoard(),
  render: () => {
    const board = agentsBoard();
    return (
      <div className="card space-y-3 p-4">
        {board ? (
          <p className="text-sm">
            {t("Your agents board:")}{" "}
            <Link href={board.href} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              🤖 {board.title}
            </Link>
          </p>
        ) : (
          <MakeAgentsBoardButton />
        )}
        <p className="text-sm font-medium">{t("An agent starts on a ticket only when you send it:")}</p>
        <HowItWorks />
      </div>
    );
  },
  done: () => !!agentsBoard(),
  next: () => {
    const board = agentsBoard();
    return board ? { href: board.href, label: t("Open the agents board") } : null;
  },
};

export const AGENTS_BOARD_CARD: TodayCard = {
  id: "agents-board",
  // (the board the setup made for the team — someone with a jobs board of their own needs no introduction)
  show: () => !getPref<string | null>(INTRO_SEEN, null) && !!teamAgentsBoard(),
  render: () => {
    const board = teamAgentsBoard()!;
    return (
      <div className="space-y-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm dark:border-violet-900 dark:bg-violet-950/40">
        <Link href={board.href} className="block font-medium hover:underline">
          🤖 {t("Your agents board")} →
        </Link>
        <p className="text-zinc-600 dark:text-zinc-300">{t("Agents work on a ticket once you send it to them from Jira:")}</p>
        <HowItWorks compact />
        <div className="text-right">
          <AgentsBoardSeenButton />
        </div>
      </div>
    );
  },
};
