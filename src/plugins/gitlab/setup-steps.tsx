import { t } from "@/lib/i18n/server";
import type { SetupStep } from "@/lib/setup/steps";
import { SetupProjects } from "./ui/SetupProjects";

/**
 * What GitLab brings into the setup assistant (lib/setup/steps.ts) for a template that names it: "gitlab-projects" — your GitLab, the
 * sign-in there, and the projects your team works on, cloned next to Zeff and each in Repos with its Jira board.
 */
export const GITLAB_SETUP_STEPS: SetupStep[] = [
  {
    id: "gitlab-projects",
    label: () => t("GitLab projects"),
    intro: () => t("The projects your team works on: each is cloned next to Zeff and goes with a Jira board — a ticket from that board is worked on in its project, the change handed in as a merge request."),
    render: async () => <SetupProjects state={await (await import("./setup")).gitlabSetupState()} />,
    done: async () => (await import("@/lib/repos")).listRepos().some((r) => r.ok && !!r.gitlabProject),
  },
];
