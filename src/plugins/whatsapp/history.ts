import { inThisAccount } from "@/db/accounts";
import { t } from "@/lib/i18n/server";
import { pullChatHistory } from "../chat-driver";

/**
 * One WhatsApp chat's whole history (WhatsApp plugin), by hand: its earlier messages loaded until
 * none are left — with `fromPhone` the chat is opened in the automation Chrome (its unread messages
 * then count as read) and older ones fetched from your phone first. Kept with the other messages
 * (folder "WhatsApp", each once by WhatsApp's id) — so the knowledge reads them too. Old ones aren't
 * gone through for todos (the Mail-Durchsicht reads the last days only).
 */
export function pullWhatsappHistory(chat: string, opts: { fromPhone?: boolean } = {}): Promise<{ ok: boolean; message: string; chat?: string; added?: number; total?: number }> {
  const { fromPhone = true } = opts;
  // Kept in the account it was started in — whichever is switched to while it runs (up to 45 min).
  return inThisAccount(() =>
    pullChatHistory({
      flag: "__zeffWhatsappHistory",
      driver: "whatsapp",
      label: "WhatsApp history",
      call: "whatsapp_history",
      args: { chat, fromPhone, openIfMissing: true },
      timeoutMs: 45 * 60000, // a long chat from the phone: many rounds
      emptyMessage: t("WhatsApp delivered nothing readable."),
    }),
  );
}
