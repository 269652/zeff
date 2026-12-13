import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { isInstalled } from "@/plugins/state";
import { getPage } from "@/plugins/workspace/store";
import { WorkspacePageBody } from "@/plugins/workspace/ui/workspace-page";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const ref = isInstalled("workspace") ? (await import("@/plugins/workspace/slugs")).resolvePageRef(id) : null;
  const page = ref !== null ? getPage(ref) : null;
  return { title: page?.title || t("Workspace") };
}

/** One page of the Workspace: a document, a database, a form, or a row of a database (its properties above its text) — ui/workspace-page.tsx. */
export default async function WorkspacePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  if (!isInstalled("workspace")) return null;
  const { id } = await params;
  // (its number or its slug — a page with a slug is at its slug: the number goes on there, with what was asked)
  const slugs = await import("@/plugins/workspace/slugs");
  const ref = slugs.resolvePageRef(id);
  const page = ref !== null ? getPage(ref) : null;
  if (!page) notFound();
  const slug = slugs.slugOfPage(page.id);
  if (slug && /^\d+$/.test(decodeURIComponent(id))) {
    const q = new URLSearchParams(Object.entries(await searchParams).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : v === undefined ? [] : [[k, v]])) as [string, string][]).toString();
    (await import("@/lib/redirect")).redirect(`/workspace/${slug}${q ? `?${q}` : ""}`);
  }
  return <WorkspacePageBody pageId={page.id} />;
}
