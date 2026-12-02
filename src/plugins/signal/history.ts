import { inThisAccount } from "@/db/accounts";
import { t } from "@/lib/i18n/server";
import { pullChatHistory } from "../chat-driver";

/**
 * One Signal chat's whole history (Signal plugin), by hand: its earlier messages loaded from Signal
 * Desktop until none are left — no chat opened, nothing marked read. Signal Desktop has what it got
 * since it was linked (nothing older comes from the phone). Kept with the other messages (folder
 * "Signal", each once by Signal's id) — so the knowledge reads them too.
 */
export function pullSignalHistory(chat: string): Promise<{ ok: boolean; message: string; chat?: string; added?: number; total?: number }> {
  return inThisAccount(() =>
    pullChatHistory({
      flag: "__zeffSignalHistory",
      driver: "signal",
      label: "Signal history",
      call: "signal_history",
      args: { chat, launch: true },
      timeoutMs: 15 * 60000,
      emptyMessage: t("Signal delivered nothing readable."),
    }),
  );
}
