import Link from "next/link";
import { t } from "@/lib/i18n/server";
import { pluginById, type PluginId } from "@/plugins/catalog";
import { catalogText } from "@/plugins/catalog-text";
import { SwitchToPort } from "./SwitchToPort";

/**
 * A built-in's address whose screen is its plugin's now (plugins/ports.ts: Todos' is the Todos plugin's page) while that plugin isn't
 * on in this account: switching to it right here — the page opens then — instead of being sent to the Plugins page.
 */
export async function PortNeeded({ builtin }: { builtin: PluginId }) {
  const p = pluginById(builtin);
  const port = await (await import("@/plugins/ports")).portOf(builtin);
  return (
    <div className="card mx-auto max-w-xl space-y-3 p-6 text-sm">
      <h1 className="text-lg font-semibold">{t("{name} comes from its plugin now", { name: catalogText(t, p.name) })}</h1>
      <p className="text-zinc-600 dark:text-zinc-300">{t("Its screen is the plugin's: switch to it in this account and it opens here.")}</p>
      {port ? <SwitchToPort builtin={builtin} /> : <p className="text-zinc-600 dark:text-zinc-300">{t("Its plugin isn't in the plugins folder — install it first under Sources.")}</p>}
      <Link href="/plugins" className="text-indigo-600 hover:underline dark:text-indigo-400">
        {t("All plugins →")}
      </Link>
    </div>
  );
}
