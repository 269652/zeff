"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { checkAllLoginsAction, checkLoginAction, openServiceLoginAction, signInWithCredentialsAction } from "@/app/actions/services";
import { openAllSignInsAction } from "@/app/actions/plugins";
import type { ActionState } from "@/app/action-helpers";
import { toast } from "./Toaster";
import { useT } from "./I18nProvider";

function useAct() {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const act = (fn: () => Promise<ActionState>) =>
    start(async () => {
      const r = await fn();
      toast(r?.ok ? (r.message ?? t("Done.")) : (r?.error ?? t("Didn't work.")), { tone: r?.ok ? "ok" : "error" });
      router.refresh();
    });
  return [pending, act] as const;
}

/**
 * A service's buttons: its sign-in page brought up in the automation Chrome (you sign in there), and a check. A service whose sign-in is a page
 * in Zeff (`href` — Jira: its token on Settings → Secrets) links there instead.
 */
export function LoginButtons({ service, label, checkable, href, credentials }: { service: string; label: string; checkable: boolean; href?: string; credentials?: boolean }) {
  const t = useT();
  const [pending, act] = useAct();
  return (
    <div className="flex shrink-0 gap-2">
      {checkable && (
        <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={() => act(() => checkLoginAction(service))} title={t("Asks {service} in the automation Chrome whether you are signed in — opens nothing", { service: label })}>
          {pending ? "…" : t("Check")}
        </button>
      )}
      {credentials && (
        <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={() => act(() => signInWithCredentialsAction(service))} title={t("Signs in by itself with the login saved on Settings → Secrets")}>
          {pending ? "…" : t("Sign in with credentials")}
        </button>
      )}
      {href ? (
        <Link href={href} className="btn btn-sm btn-primary" title={t("Enter {service}'s address and your token on Settings → Secrets", { service: label })}>
          {t("Sign in")}
        </Link>
      ) : (
      <button
        type="button"
        className="btn btn-sm btn-primary"
        disabled={pending} aria-busy={!!pending || undefined}
        onClick={() => act(() => openServiceLoginAction(service))}
        title={t("Brings {service} to the front in the automation Chrome (opens it, starts Chrome if needed) — you sign in there yourself", { service: label })}
      >
        {t("Sign in")}
      </button>
      )}
    </div>
  );
}

/** A tab per service that isn't signed in yet, in the automation Chrome — the setup's way to show all the login pages at once. */
export function OpenAllSignInsButton() {
  const t = useT();
  const [pending, act] = useAct();
  return (
    <button type="button" className="btn btn-sm btn-primary" disabled={pending} aria-busy={!!pending || undefined} onClick={() => act(openAllSignInsAction)} title={t("Opens the sign-in page of every service that isn't signed in yet, each in its own tab — you sign in yourself")}>
      {pending ? t("Opening …") : t("Open all sign-in pages")}
    </button>
  );
}

/** Every checkable service checked in turn. */
export function CheckAllLoginsButton() {
  const t = useT();
  const [pending, act] = useAct();
  return (
    <button type="button" className="btn btn-sm" disabled={pending} aria-busy={!!pending || undefined} onClick={() => act(checkAllLoginsAction)}>
      {pending ? t("Checking…") : t("Check all")}
    </button>
  );
}

/** Checks every checkable service once when the step is opened (so the list shows who is signed in, not "unknown"). */
export function AutoCheckLogins() {
  const t = useT();
  const router = useRouter();
  const [checking, start] = useTransition();
  useEffect(() => {
    let skip = false;
    try {
      skip = sessionStorage.getItem("zeff-logins-autochecked") === "1";
      sessionStorage.setItem("zeff-logins-autochecked", "1");
    } catch {
      // checked every time, then
    }
    if (skip) return;
    start(async () => {
      await checkAllLoginsAction().catch(() => undefined);
      router.refresh();
    });
  }, [router]);
  return checking ? <p className="text-xs text-zinc-500">{t("Checking who is signed in …")}</p> : null;
}
