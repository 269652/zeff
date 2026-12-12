"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useT } from "@/components/I18nProvider";
import { toast } from "@/components/Toaster";
import { createEnvFileAction, makeAtlassianTokensAction, openAtlassianSignInAction, saveAtlassianAddressesAction } from "../setup-actions";
import type { AtlassianState, TokensReport } from "../setup";

/**
 * The setup's "Jira & Confluence" step: the addresses (filled in from .env — or .env.example's examples, and then a .env offered), the
 * sign-in in the automation Chrome (yourself: single sign-on, MFA), then the tokens made there and kept in this account's Secrets.
 */
export function SetupAtlassian({ state, gitlab }: { state: AtlassianState; gitlab?: string }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [jira, setJira] = useState(state.jira.url);
  const [confluence, setConfluence] = useState(state.confluence.url);
  const [report, setReport] = useState<TokensReport | null>(null);
  const saved = jira.trim().replace(/\/+$/, "") === state.jira.url && confluence.trim().replace(/\/+$/, "") === state.confluence.url && state.jira.from === "account";
  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? (r.message ?? t("Done.")) : (r.error ?? t("Didn't work.")), { tone: r.ok ? "ok" : "error", ms: 9000 });
      if (r.ok) router.refresh();
    });
  const fromNote = (s: AtlassianState["jira"]) =>
    s.from === "account" ? t("this account's") : s.from === "env-file" ? t("from .env") : s.from === "env" ? t("from Zeff's environment") : s.from === "example" ? t("an example from .env.example — put in yours") : "";
  const tokenNote = (s: AtlassianState["jira"]) => (s.token === "account" ? t("its token: this account's own ✓") : s.token === "env" ? t("its token: the one in .env — the same for every account") : t("no token yet"));

  return (
    <div className="space-y-4">
      <section className="card space-y-3 p-4">
        <h3 className="font-medium">1. {t("The addresses")}</h3>
        <label className="block space-y-1 text-sm">
          <span className="text-zinc-600 dark:text-zinc-300">{t("Jira")}</span>
          <input className="input w-full font-mono text-sm" value={jira} onChange={(e) => setJira(e.target.value)} placeholder="https://jira.example.com" />
          <span className="block text-xs text-zinc-500">
            {fromNote(state.jira)} · {tokenNote(state.jira)}
          </span>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-zinc-600 dark:text-zinc-300">
            {t("Confluence")} <span className="text-zinc-400">({t("optional")})</span>
          </span>
          <input className="input w-full font-mono text-sm" value={confluence} onChange={(e) => setConfluence(e.target.value)} placeholder="https://confluence.example.com" />
          <span className="block text-xs text-zinc-500">
            {fromNote(state.confluence)}
            {state.confluence.url ? ` · ${tokenNote(state.confluence)}` : ""}
          </span>
        </label>
        <button type="button" className={`btn btn-sm ${saved ? "" : "btn-primary"}`} disabled={pending || !jira.trim()} aria-busy={pending || undefined} onClick={() => run(() => saveAtlassianAddressesAction({ jira, confluence }))}>
          {saved ? t("Saved ✓") : t("Save the addresses")}
        </button>
        {!state.envFile && (
          <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
            <p className="font-medium">{t("There's no .env yet.")}</p>
            <p className="text-zinc-600 dark:text-zinc-300">{t("Make one from .env.example with these addresses — the next account (and the next colleague on this PC) starts from them. No token goes into it.")}</p>
            <button type="button" className="btn btn-sm mt-2" disabled={pending || !jira.trim()} aria-busy={pending || undefined} onClick={() => run(() => createEnvFileAction({ jira, confluence, gitlab }))}>
              {t("Make .env")}
            </button>
          </div>
        )}
      </section>

      <section className="card space-y-3 p-4">
        <h3 className="font-medium">2. {t("Sign in — in the browser")}</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-zinc-600 dark:text-zinc-300">
          <li>{t("Open Jira in the automation Chrome (the browser Zeff works in).")}</li>
          <li>{t("Sign in there as always — single sign-on, your authenticator, whatever your company uses.")}</li>
          <li>{t("Back here: Zeff makes a personal access token there and keeps it in this account's Secrets — for Zeff and for the agents' Jira MCP. You never copy a token.")}</li>
        </ol>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-sm" disabled={pending || state.jira.from !== "account"} aria-busy={pending || undefined} onClick={() => run(() => openAtlassianSignInAction("jira"))}>
            {t("Open Jira")}
          </button>
          {state.confluence.url && state.confluence.from === "account" && (
            <button type="button" className="btn btn-sm" disabled={pending} aria-busy={pending || undefined} onClick={() => run(() => openAtlassianSignInAction("confluence"))}>
              {t("Open Confluence")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={pending || state.jira.from !== "account"}
            aria-busy={pending || undefined}
            onClick={() =>
              start(async () => {
                const r = await makeAtlassianTokensAction();
                setReport(r.report ?? null);
                toast(r.ok ? (r.message ?? t("Done.")) : (r.error ?? t("Didn't work.")), { tone: r.ok ? "ok" : "error", ms: 12000 });
                if (r.ok) router.refresh();
              })
            }
          >
            {pending ? t("Making the tokens …") : t("I'm signed in — make the tokens")}
          </button>
        </div>
        {state.jira.from !== "account" && <p className="text-xs text-zinc-500">{t("Save the addresses first.")}</p>}
        {report && (
          <ul className="space-y-1 text-sm">
            <li>
              {report.jira.ok ? "✓" : "✗"} Jira: {report.jira.ok ? t("token made — signed in as {user}", { user: report.user ?? report.jira.user ?? "?" }) : report.jira.signin ? t("not signed in there yet") : report.jira.error}
            </li>
            {report.confluence && (
              <li>
                {report.confluence.ok ? "✓" : "✗"} Confluence: {report.confluence.ok ? t("token made") : report.confluence.signin ? t("not signed in there yet") : report.confluence.error}
              </li>
            )}
          </ul>
        )}
        {state.connected && !report && <p className="text-sm text-emerald-700 dark:text-emerald-400">✓ {t("Connected as {user} ({day}).", { user: state.connected.user, day: state.connected.at.slice(0, 10) })}</p>}
      </section>
    </div>
  );
}
