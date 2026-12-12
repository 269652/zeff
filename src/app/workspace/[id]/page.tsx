import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { isInstalled } from "@/plugins/state";
import { loadDatabaseAction } from "@/plugins/workspace/actions/databases";
import { backlinks, breadcrumbs, getDatabase, getPage, inTemplates, templateTree, touchOpened, tree } from "@/plugins/workspace/store";
import { PageView } from "@/plugins/workspace/ui/PageView";
import { ArchivedNotice } from "@/plugins/workspace/ui/Trash";
import { LageStrip } from "@/plugins/jira-lage/LageStrip";
import { BlockSeedProvider } from "@/plugins/workspace/ui/block-seed";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const ref = isInstalled("workspace") ? (await import("@/plugins/workspace/slugs")).resolvePageRef(id) : null;
  const page = ref !== null ? getPage(ref) : null;
  return { title: page?.title || t("Workspace") };
}

/** One page of the Workspace: a document, a database, a form, or a row of a database (its properties above its text). */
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
  if (page.archivedAt) return <ArchivedNotice id={page.id} title={page.title} />;
  touchOpened(page.id);
  const isRow = page.dbId !== null;
  // A row whose database has a custom view (a person's page): its page starts with that view's block — written once, here.
  const rowViews = isRow ? await import("@/plugins/workspace/row-views") : null;
  rowViews?.ensureRowView(page.id);
  // A database's app views: their templates in the database (yours and the AI's to change), kept up with the app's while unchanged.
  if (page.kind === "database") (await import("@/plugins/workspace/app-templates")).ensureAppTemplates(page.id);
  const fresh = getPage(page.id) ?? page;
  const row = isRow ? await loadDatabaseAction(page.dbId!) : null;
  const database = page.kind === "database" ? await loadDatabaseAction(page.id) : null;
  const form = page.kind === "form" ? (await import("@/plugins/workspace/forms")).getForm(page.id) : null;
  const ofTemplates = !isRow && inTemplates(page.id);
  // A plugin's page (a learning space: Learn's courses above its text) — told from the page by the plugin (page-apps.ts).
  // (A row of a plugin's database too: a course of Learn's shows its course, a step its lesson.)
  const app = page.kind === "page" && !ofTemplates ? await (await import("@/plugins/workspace/page-apps")).pageApp(page.id) : null;
  const view = (
    <PageView
      key={page.id}
      page={{
        id: page.id,
        kind: page.kind,
        title: page.title,
        icon: page.icon,
        cover: page.cover,
        content: fresh.content as never,
        rev: fresh.rev,
        favorite: page.favorite,
        fullWidth: page.fullWidth,
        smallText: page.smallText,
        locked: page.locked,
        template: page.template,
        inTemplates: ofTemplates,
        isRow,
        layoutFits: !!rowViews?.rowLayoutFits(page.id),
        updatedAt: page.updatedAt,
        crumbs: breadcrumbs(page.id),
        backlinks: backlinks(page.id).map((b) => ({ id: b.id, title: b.title, icon: b.icon })),
        children: (ofTemplates ? templateTree() : tree())
          // (A day list's log is its History tab, not a sub-page.)
          .filter((x) => x.parentId === page.id && !x.dayLogOf)
          .map((x) => ({ id: x.id, title: x.title, icon: x.icon, kind: x.kind })),
      }}
      row={row?.ok ? { initial: row.data, dbId: page.dbId! } : null}
      database={database?.ok ? database.data : null}
      form={form}
      app={app}
    />
  );
  // A page that shows blocks of your own (a block in its text, a view using one): they come with it — drawn in its first HTML, not
  // after a read that queues behind the page's others (ui/use-blocks.ts).
  const usesBlocks = JSON.stringify(fresh.content ?? "").includes('"zeffBlock"') || (database?.ok && database.data.schema.views.some((v) => v.template?.includes("<use ")));
  const blocks = usesBlocks ? (await import("@/plugins/workspace/block-store")).listBlocks() : null;
  const seeded = blocks ? <BlockSeedProvider blocks={blocks}>{view}</BlockSeedProvider> : view;
  // The Jira briefing's run buttons over its databases (Meine Lage, a Jira board's).
  if (page.kind !== "database") return seeded;
  return (
    <>
      <LageStrip dbId={page.id} />
      {seeded}
    </>
  );
}
