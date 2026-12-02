/** WhatsApp's action, run: a message through WhatsApp Web in the automation Chrome (on your click). Server only. */
import type { TodoOp } from "@/lib/todos/shared";
import { t } from "@/lib/i18n/server";
import type { ActionResult } from "../actions/run-types";
import { runChatMessage } from "../chat-driver";

export function runWhatsappMessage(op: Extract<TodoOp, { type: "whatsapp-message" }>): Promise<ActionResult> {
  return runChatMessage({
    driver: "whatsapp",
    label: "WhatsApp",
    call: "whatsapp_send",
    chat: op.chat,
    text: op.body,
    messages: {
      sent: (chat) => t("WhatsApp message sent to {chat}", { chat }),
      sentUnseen: (chat) => t("WhatsApp message sent to {chat} (not seen in the chat yet — please check quickly)", { chat }),
      noAnswer: t("WhatsApp didn't answer."),
    },
  });
}
