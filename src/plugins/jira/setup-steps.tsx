import { t } from "@/lib/i18n/server";
import { getPref } from "@/lib/prefs";
import type { SetupStep } from "@/lib/setup/steps";
import { SetupAtlassian } from "./ui/SetupAtlassian";
import { SetupBoards } from "./ui/SetupBoards";

/**
 * What Jira brings into the setup assistant (lib/setup/steps.ts) for a template that names it: "jira-connect" — Jira's and
 * Confluence's addresses, the sign-in in the browser and the tokens made there — and "jira-boards" — the team's boards to follow.
 */
export const JIRA_SETUP_STEPS: SetupStep[] = [
  {
    id: "jira-connect",
    label: () => t("Jira & Confluence"),
    intro: () => t("Where your Jira and Confluence are, then sign in in the browser — Zeff makes its own access tokens there, for itself and for the agents' Jira MCP."),
    render: async () => {
      const { atlassianState } = await import("./setup");
      const { envAddresses } = await import("@/lib/env-file");
      return <SetupAtlassian state={atlassianState()} gitlab={envAddresses().GITLAB_URL ?? process.env.GITLAB_URL?.trim() ?? ""} />;
    },
    done: () => !!getPref<unknown>("setup.atlassian", null),
  },
  {
    id: "jira-boards",
    label: () => t("Jira boards"),
    intro: () => t("Your team's boards: their tickets come into Zeff, each board a database in the Workspace — where you send a ticket to the agents."),
    render: async () => {
      const { followedBoards } = await import("./setup");
      const { jiraRestOn } = await import("@/lib/jira/connection");
      return <SetupBoards followed={await followedBoards()} connected={jiraRestOn()} />;
    },
    done: async () => (await (await import("./setup")).followedBoards()).length > 0,
    next: async () => ((await (await import("./setup")).followedBoards()).length ? { href: "/jira", label: t("Your Jira tickets") } : null),
  },
];
