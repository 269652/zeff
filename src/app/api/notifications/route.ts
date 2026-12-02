import "@/plugins/contributions"; // (static on purpose — what this route loads reaches it anyway: docs/plugins/performance.md, "Compiling")
import { connection } from "next/server";
import { notificationItems, type NotificationItem } from "@/lib/plugin-kit/notification-items";

/**
 * What's worth a desktop notification right now (the launcher polls it and shows each id once):
 * sign-ins Zeff needs, agents asking you — and what the plugins contribute (a due todo, a person's
 * day), the account you're in. Ids are stable (a due todo's per day), so a poller can remember what
 * it showed.
 */
export async function GET() {
  await connection();
  const items: NotificationItem[] = [];
  const { listAttention } = await import("@/lib/attention");
  // A source not well only a short while: not yet (its desktop notification comes once it has lasted — lib/attention.ts).
  for (const a of await listAttention()) if (a.notify !== false) items.push({ id: a.key, title: a.title, body: a.body.slice(0, 200), href: a.href ?? (a.kind === "login" ? "/settings/connections#sign-ins" : "/heute"), at: a.at });
  // The plugins' candidates (their server.ts contributes them; the installed plugins' only). One failing never empties the rest.
  for (const { plugin, impl } of notificationItems.list()) {
    try {
      items.push(...(await impl()));
    } catch (e) {
      console.error(`[notifications:${plugin}]`, e);
    }
  }
  return Response.json({ items });
}
