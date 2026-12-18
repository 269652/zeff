import { reportLink } from "@/plugins/zeiterfassung/to-plugin";
import { fullScreen } from "@/lib/full-screen";

/**
 * Where Home ("/") goes: the weekly report full screen (the Time tracking plugin's week tab), else the first installed application —
 * null for a new Zeff (or account) before its setup: "/" itself then (the layout shows the way into the setup assistant).
 */
export async function homeTarget(sp: { week?: string; by?: string } = {}): Promise<string | null> {
  if (!(await import("@/lib/ai")).getAppSettings().setupDoneAt) return null;
  const { isInstalled } = await import("@/plugins/state");
  if (!isInstalled("weekly-report")) return (await import("@/plugins/tabs")).firstAppTab();
  // (From the header menu: the app full screen — no header, no Workspace sidebar; Esc or ⤡ brings them back.)
  return fullScreen(await reportLink({ view: "week", week: sp.week, by: sp.by }));
}

export { HOME_STAY } from "@/lib/home-stay";
