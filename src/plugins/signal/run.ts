/** Signal's action, run: a message through Signal Desktop (on your click). Server only. */
import type { TodoOp } from "@/lib/todos/shared";
import { t } from "@/lib/i18n/server";
import type { ActionResult } from "../actions/run-types";
import { runChatMessage } from "../chat-driver";

export function runSignalMessage(op: Extract<TodoOp, { type: "signal-message" }>): Promise<ActionResult> {
  return runChatMessage({
    driver: "signal",
    label: "Signal",
    call: "signal_send",
    chat: op.chat,
    text: op.body,
    messages: {
      sent: (chat) => t("Signal message sent to {chat}", { chat }),
      sentUnseen: (chat) => t("Signal message sent to {chat} (not seen in the chat yet — please check quickly)", { chat }),
      noAnswer: t("Signal didn't answer."),
    },
  });
}
