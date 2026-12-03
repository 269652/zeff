import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { isInstalled } from "@/plugins/state";
import { getPage } from "@/plugins/workspace/store";
import { TicketFocus } from "@/plugins/workspace/ui/ticket-focus";

async function rowOf(id: string) {
  const ref = (await import("@/plugins/workspace/slugs")).resolvePageRef(id);
  const page = ref !== null ? getPage(ref) : null;
  return page && page.dbId !== null && !page.archivedAt ? page : null;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const page = isInstalled("workspace") ? await rowOf((await params).id) : null;
  return { title: page?.title || t("Focus") };
}

/** One ticket (a row of a board) to work on with nothing else around it: the focus view (ui/ticket-focus). */
export default async function TicketFocusPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string }> }) {
  await connection();
  if (!isInstalled("workspace")) return null;
  const page = await rowOf((await params).id);
  if (!page) notFound();
  // (back to where it was opened from — a page of the Workspace only — else the board it's on)
  const from = (await searchParams).from;
  const back = from && from.startsWith("/") && !from.startsWith("//") ? from : `/workspace/${page.dbId}`;
  return <TicketFocus rowId={page.id} back={back} />;
}
