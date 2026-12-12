"use server";

import { revalidatePath } from "next/cache";
import { errorMessage } from "@/lib/errors";
import { t } from "@/lib/i18n/server";
import type { ActionState } from "@/app/action-helpers";
import type { BoardHit, TokensReport } from "./setup";

/** The Jira setup steps' actions (setup.ts): addresses, .env, sign-in, tokens, boards. */

const done = () => revalidatePath("/setup");

/** Jira's and Confluence's addresses kept for this account. */
export async function saveAtlassianAddressesAction(v: { jira: string; confluence?: string }): Promise<ActionState> {
  try {
    (await import("./setup")).saveAddresses({ jira: String(v?.jira ?? ""), confluence: String(v?.confluence ?? "") });
    done();
    return { ok: true, message: t("Saved.") };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** No .env yet: one made from .env.example with these addresses (and kept for this account too). */
export async function createEnvFileAction(v: { jira: string; confluence?: string; gitlab?: string }): Promise<ActionState> {
  try {
    const jira = String(v?.jira ?? "").trim();
    const confluence = String(v?.confluence ?? "").trim();
    const gitlab = String(v?.gitlab ?? "").trim();
    (await import("./setup")).saveAddresses({ jira, confluence });
    const file = (await import("@/lib/env-file")).createEnvFile({ JIRA_URL: jira, ...(confluence ? { CONFLUENCE_URL: confluence } : {}), ...(gitlab ? { GITLAB_URL: gitlab } : {}) });
    done();
    return { ok: true, message: t("{file} made from .env.example — the next account starts from these addresses.", { file }) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** Jira (or Confluence) in front in the automation Chrome, to sign in there. */
export async function openAtlassianSignInAction(site: "jira" | "confluence"): Promise<ActionState> {
  try {
    const r = await (await import("./setup")).openSignIn(site === "confluence" ? "confluence" : "jira");
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** Signed in: the tokens made in the automation Chrome and kept in this account's Secrets. */
export async function makeAtlassianTokensAction(): Promise<ActionState & { report?: TokensReport }> {
  try {
    const report = await (await import("./setup")).makeTokens();
    done();
    return { ok: report.jira.ok, report, ...(report.jira.ok ? { message: t("Connected to Jira as {user}.", { user: report.user ?? "?" }) } : { error: report.jira.signin ? t("Not signed in to Jira in the automation Chrome yet — sign in there, then try again.") : (report.jira.error ?? t("Didn't work.")) }) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** Jira's boards by name. */
export async function searchJiraBoardsAction(q: string): Promise<ActionState & { boards?: BoardHit[] }> {
  try {
    return { ok: true, boards: await (await import("./setup")).searchBoards(String(q ?? "")) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** The boards to follow (and the ones not to any more). */
export async function chooseJiraBoardsAction(boards: { id: number; name: string; type?: string }[], off: number[] = []): Promise<ActionState> {
  try {
    const n = await (await import("./setup")).chooseBoards(Array.isArray(boards) ? boards.map((b) => ({ id: Number(b.id), name: String(b.name), type: b.type ? String(b.type) : undefined })) : [], Array.isArray(off) ? off.map(Number) : []);
    // (their tickets read at once — a new team needs not wait for the next sync)
    if (n) await (await import("@/lib/sync/registry")).startSync("jira").catch(() => null);
    done();
    return { ok: true, message: n === 1 ? t("1 board followed — its tickets are being read now.") : t("{n} boards followed — their tickets are being read now.", { n }) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}
