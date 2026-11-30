import { dbFormsPoint, dbTogglesPoint } from "@/plugins/workspace/db-toggles";
import { t } from "@/lib/i18n/server";
import { boardOfDatabase, briefingDatabase, lageBoardIds, setLageBoard } from "./to-workspace";
import * as cp0 from "@/lib/code-projects";

/**
 * What the Jira briefing puts on a Jira board's database (the slot in its view bar — workspace/db-toggles.ts). Server only.
 *
 *  - "In Meine Lage": the board's tickets come into Meine Lage (its pipeline's Jira source takes them besides yours and the ones you
 *    follow), or go again.
 *  - "Project: …": the code project the board belongs to — chosen, or made right there (a folder on this computer: its git repos are
 *    found and kept as Repos), with its branch settings. Workers on the board's tickets work in that project's repo.
 */
dbTogglesPoint.contribute("jira-lage", [
  {
    id: "meine-lage",
    label: () => t("In Meine Lage"),
    tip: () => t("This board's tickets in Meine Lage — besides the ones on you and the ones you follow"),
    applies: (dbId) => boardOfDatabase(dbId) !== null && briefingDatabase() !== null,
    get: (dbId) => {
      const board = boardOfDatabase(dbId);
      return board !== null && lageBoardIds().includes(board);
    },
    set: async (dbId, on) => {
      const board = boardOfDatabase(dbId);
      if (board !== null) await setLageBoard(board, on);
    },
  },
]);

const NEW = "new";
const NONE = "";

dbFormsPoint.contribute("jira-lage", [
  {
    id: "project",
    label: (dbId) => {
      const board = boardOfDatabase(dbId);
      const p = board !== null ? cp0.projectOfBoard(board) : null;
      return p ? t("Project: {name}", { name: p.name }) : t("Project …");
    },
    tip: () => t("The code project of this board: its folder and repos, where workers implement its tickets, and how branches go"),
    applies: (dbId) => boardOfDatabase(dbId) !== null,
    form: (dbId) => {
      const cp = cp0;
      const board = boardOfDatabase(dbId)!;
      const current = cp.projectOfBoard(board);
      const list = cp.listCodeProjects();
      return {
        title: t("Project of this board"),
        intro: t("Pick a project, or make one: a folder on this computer — its git repos are found and kept as Repos. Workers on this board's tickets work there."),
        submit: t("Save"),
        fields: [
          {
            name: "project",
            label: t("Project"),
            type: "select",
            value: current ? String(current.id) : list.length ? NONE : NEW,
            options: [{ value: NONE, label: t("— none —") }, ...list.map((p) => ({ value: String(p.id), label: `${p.name} · ${p.path}` })), { value: NEW, label: t("+ New project") }],
          },
          { name: "name", label: t("Name (new project)"), type: "text", placeholder: "BMG GSB 11" },
          { name: "path", label: t("Folder (new project)"), type: "text", placeholder: "C:\\Users\\…\\Coding\\BMG\\gsb11", help: t("Its git repos — the folder itself or folders in it — become Repos.") },
          { name: "baseBranch", label: t("Base branch"), type: "text", value: current?.baseBranch ?? "", placeholder: "main", help: t("Feature branches start from it and go back into it. Empty: the repo's default branch.") },
          { name: "branchPattern", label: t("Feature branch name"), type: "text", value: current?.branchPattern ?? "", placeholder: "{type}/{ticket}-{slug}", help: t("{type} = feature or fix, {ticket} = the ticket key, {slug} = what changes, briefly. Empty: Zeff's default.") },
          {
            name: "backend",
            label: t("AI for the workers"),
            type: "select",
            value: current?.backend ?? "",
            options: [
              { value: "", label: t("As in the AI settings") },
              { value: "copilot", label: "GitHub Copilot" },
              { value: "claude", label: "Claude" },
              { value: "codex", label: "Codex" },
            ],
          },
          {
            name: "integrate",
            label: t("Taking in the base branch"),
            type: "select",
            value: current?.integrate ?? "merge",
            options: [
              { value: "merge", label: t("Merge (no rewritten history)") },
              { value: "rebase", label: t("Rebase (a straight line, force-with-lease on push)") },
            ],
          },
        ],
      };
    },
    send: async (dbId, v) => {
      const cp = cp0;
      const board = boardOfDatabase(dbId);
      if (board === null) return;
      const settings = { baseBranch: v.baseBranch, branchPattern: v.branchPattern, integrate: v.integrate, backend: v.backend };
      if (v.project === NONE) {
        cp.assignBoard(board, null);
        return t("The board belongs to no project now.");
      }
      if (v.project === NEW) {
        const { project, added } = cp.saveCodeProject({ name: v.name, path: v.path, ...settings });
        cp.assignBoard(board, project.id);
        return added.length ? t("Project “{name}” made — repos found: {repos}.", { name: project.name, repos: added.join(", ") }) : t("Project “{name}” made.", { name: project.name });
      }
      const p = cp.getCodeProject(Number(v.project));
      if (!p) throw new Error(t("That project isn't there any more."));
      const { added } = cp.saveCodeProject({ name: p.name, path: p.path, ...settings }, p.id);
      cp.assignBoard(board, p.id);
      return added.length ? t("Board assigned to “{name}” — new repos found: {repos}.", { name: p.name, repos: added.join(", ") }) : t("Board assigned to “{name}”.", { name: p.name });
    },
  },
]);
