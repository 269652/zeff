"use server";

import { revalidatePath } from "next/cache";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import type { ActionState } from "@/app/action-helpers";
import type { GitlabProject } from "@/lib/gitlab/reply";
import type { AddedProject } from "./setup";

/** The GitLab setup step's actions (setup.ts): the address, the sign-in, your projects, one cloned and added to Repos. */

const done = () => revalidatePath("/setup");

/** Your GitLab's address kept for this account. */
export async function saveGitlabAddressAction(base: string): Promise<ActionState> {
  try {
    const v = await (await import("./setup")).saveGitlabAddress(String(base ?? ""));
    done();
    return { ok: true, message: t("Reads {host}.", { host: new URL(v).host }) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** GitLab in front in the automation Chrome, to sign in there. */
export async function openGitlabSignInAction(): Promise<ActionState> {
  try {
    const r = await (await import("./setup")).openGitlabSignIn();
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** Your projects by name. */
export async function searchGitlabProjectsAction(q: string): Promise<ActionState & { projects?: GitlabProject[] }> {
  try {
    return { ok: true, projects: await (await import("./setup")).searchProjects(String(q ?? "")) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** One project cloned into the folder (or the clone there taken) and added to Repos with its Jira board. */
export async function addGitlabProjectAction(v: { project: string; ssh?: string; http?: string; board?: number | null; folder: string }): Promise<ActionState & { added?: AddedProject }> {
  try {
    const added = await (await import("./setup")).addProject({
      project: String(v?.project ?? ""),
      ssh: String(v?.ssh ?? ""),
      http: String(v?.http ?? ""),
      board: v?.board == null ? null : Number(v.board),
      folder: String(v?.folder ?? ""),
    });
    done();
    return { ok: true, added, message: added.via ? t("{name} cloned to {path}.", { name: added.name, path: added.path }) : t("{name} is at {path} already — added.", { name: added.name, path: added.path }) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}
