"use client";

import { useEffect } from "react";
import { useParams } from "next/navigation";
import { useT } from "@/components/I18nProvider";
import { reportPageFailed } from "@/components/UsageBeacon";
import { usePagePathname } from "@/lib/use-page-pathname";
import { isStaleActionError, reloadIfStale } from "@/lib/stale-page";
import { isTransientError } from "@/kernel/transient-errors";
import { FixButton } from "@/components/problems/FixButton";

/** A page that failed while rendering: what went wrong, and a way to try again (re-renders the page). */
export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const t = useT();
  const path = usePagePathname();
  const params = useParams();
  useEffect(() => {
    // A page older than the server (it was rebuilt): fetched again as it is now.
    if (reloadIfStale(error)) return;
    console.error(error);
    // (That this page failed is noted — its route only, nothing of the error: lib/usage. Kept only while the switch is on. One
    // that failed on the server has an id, and was noted there: instrumentation.ts.)
    if (!error.digest) reportPageFailed(path, params ?? {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per error, not again when the address changes under it
  }, [error]);

  return (
    <div className="flex h-[calc(100dvh-7rem)] items-center justify-center p-4">
      <section className="card w-full max-w-md space-y-3 p-6 text-center" role="alert">
        <h1 className="text-lg font-semibold">{t("Something went wrong")}</h1>
        <p role="alert" className="alert-error text-left break-words">{isStaleActionError(error) || /router state header|ChunkLoadError|Loading (?:CSS )?chunk/i.test(error.message) ? t("Zeff was updated while this page was open — reload the page.") : error.message || t("An unexpected error occurred.")}</p>
        {error.digest && <p className="text-xs text-zinc-400">{t("Error ID: {id}", { id: error.digest })}</p>}
        <div className="flex flex-col items-center gap-2">
          <button type="button" onClick={() => retry()} className="btn btn-primary btn-sm">
            {t("Try again")}
          </button>
          {/* (a moment of the framework or the connection — a tab of an older build, a load cut off — is nothing to repair: Try again) */}
          {!isTransientError(error) && <FixButton report={{ kind: "page", ref: path, title: t("The page {path} failed", { path }), href: path, error: error.message || "failed", detail: { situation: { path, url: typeof location !== "undefined" ? location.pathname + location.search : path, viewport: typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : null, agent: typeof navigator !== "undefined" ? navigator.userAgent : null }, ...(error.stack ? { stack: error.stack } : {}), ...(error.digest ? { digest: error.digest } : {}) } }} />}
        </div>
      </section>
    </div>
  );
}
