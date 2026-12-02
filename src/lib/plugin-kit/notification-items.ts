import { extensionPoint } from "./extension-point";

/**
 * What's worth a desktop notification right now (the launcher polls /api/notifications and shows each
 * id once). A plugin contributes its candidates from its server.ts — a due todo, a person's day —
 * instead of the route knowing each feature's store. Ids must be stable (a due todo's per day), so a
 * poller can remember what it showed. Only the installed plugins' are asked (the point's list()).
 */
export type NotificationItem = { id: string; title: string; body: string; href: string; at: string };

export const notificationItems = extensionPoint<() => NotificationItem[] | Promise<NotificationItem[]>>("core.notificationItems");
