import type { Metadata } from "next";
import { connection } from "next/server";
import { t } from "@/lib/i18n/server";
import { PluginNotInstalled } from "@/components/PluginNotInstalled";
import { isInstalled } from "@/plugins/state";

export async function generateMetadata(): Promise<Metadata> {
  return { title: t("Todos") };
}

/**
 * Todos live in the Workspace: its page "Todos" shown by the Todos plugin's view (zeff-plugins/plugins/todos-ext). This is the way in the links have always used
 * (/todos?todos=done, /todos?part=tickets, /todos?view=recap&day=…): the page is shown right here — full screen, with the tab set — not sent on to its
 * number in the Workspace (another one in each account). Without the plugin: switching to it, here.
 */
export default async function TodosPage({ searchParams }: { searchParams: Promise<{ todos?: string; part?: string; view?: string; day?: string; ticket?: string }> }) {
  await connection();
  if (!isInstalled("todos")) return <PluginNotInstalled id="todos" />;
  if (!isInstalled("workspace")) return <PluginNotInstalled id="workspace" />;
  const { todosApp, todosLinkState } = await import("@/plugins/workspace/todos-app");
  const id = todosApp();
  if (!id) {
    const { PortNeeded } = await import("@/components/ext/PortNeeded");
    return <PortNeeded builtin="todos" />;
  }
  const { AppPage } = await import("@/plugins/workspace/ui/workspace-page");
  return <AppPage pageId={id} state={todosLinkState(await searchParams)} />;
}
