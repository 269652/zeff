"use client";

import type { ChatEmbed } from "../chat-embed";
import { TicketsEmbedCard } from "@/plugins/jira-lage/TicketPick";
import { WidgetEmbedCard } from "./widget-embed";
import { ModEmbedCard } from "./mod-embed";
import { LambdaEmbedCard } from "./change-card";

/** What a tool showed in a chat, as a view draws it (<embed value=… keep=…>): the JSON a conversation's shown field keeps — nothing else shows. */
export function ShownEmbed({ value, keep, pageId }: { value: string; keep?: string; pageId?: number }) {
  let e: ChatEmbed | null = null;
  try {
    const v = JSON.parse(value) as ChatEmbed;
    e = v && typeof v === "object" && typeof v.kind === "string" ? v : null;
  } catch {
    // (not what a tool showed: nothing)
  }
  if (!e) return null;
  if (e.kind === "widget" && typeof e.html === "string") return <WidgetEmbedCard embed={{ ...e, libs: e.libs ?? [], writes: e.writes ?? [], pageId: e.pageId ?? null }} pageId={pageId} keep={keep} />;
  if (e.kind === "tickets") return <TicketsEmbedCard embed={e} />;
  if (e.kind === "mod") return <ModEmbedCard embed={e} />;
  if (e.kind === "lambda") return <LambdaEmbedCard embed={e} />;
  return null;
}
