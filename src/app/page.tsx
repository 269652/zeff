import type { Metadata } from "next";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { redirect } from "@/lib/redirect";
import { homeTarget } from "@/app/home-target";

export async function generateMetadata(): Promise<Metadata> {
  return { title: t("Weekly report") };
}
/**
 * Home is the weekly report: the time report of the Time tracking plugin (zeff-plugins/plugins/zeiterfassung-ext), its week tab. A new Zeff (or account): nothing
 * here — the layout shows the way into the setup assistant. Without the weekly report: the first installed application. Without the plugin: the Plugins page.
 */
export default async function WeekPage({ searchParams }: { searchParams: Promise<{ week?: string; by?: string }> }) {
  await connection();
  // (A page load of "/" doesn't come here: the proxy sends it to /api/home, a redirect before anything is sent. This is "/" reached
  // from within the app — a link, router.push — and a new Zeff before its setup.)
  const target = await homeTarget(await searchParams);
  return target ? redirect(target) : null;
}
