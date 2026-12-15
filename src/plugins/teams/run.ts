/** The Teams plugin's action, run: a 1:1 message through the Teams driver in the automation Chrome. Server only. */
import type { TodoOp } from "@/lib/todos/shared";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n/server";
import { resultToPayload } from "@/lib/mcp/stdio";
import { saveTeamsMessages, type TeamsMessageInput } from "@/lib/teams/store";
import { runDriver } from "../drivers";
import type { ActionResult } from "../actions/run-types";

/** A Teams message — 1:1, or into a group chat (`chat`: its id) — through the Teams driver (src/plugins/teams/driver.mjs) in the automation Chrome. */
type SentTeams = { to: string; newChat: boolean; away: string | null; message: (TeamsMessageInput & { link: string; sentAt: number }) | null };
async function sendTeamsMessage(to: string, body: string, chat?: string): Promise<SentTeams> {
  return runDriver(
    "teams",
    "Teams",
    async (call) => {
      const r = resultToPayload(await call("teams_send", { to, text: body, ...(chat ? { chat } : {}) }));
      // (only its answer says it went: who it went to — anything else is no "sent")
      if (!r || typeof r !== "object" || !(r as SentTeams).to) throw new Error(typeof r === "string" ? r.replace(/^Error:\s*/, "") : t("Teams gave no answer — the message may not have gone out."));
      return r as SentTeams;
    },
    180000,
  );
}

/** Send it — kept (its link, a badge) and named on the todo, so it's known it went out. */
export async function runTeamsMessage(op: Extract<TodoOp, { type: "teams-message" }>): Promise<ActionResult> {
      // (a group chat by its id — its name is checked against the chat that opens; a person by their full name)
      const r = op.chat ? await sendTeamsMessage(op.to, op.body, op.chat) : await sendTeamsMessage(await (await import("@/plugins/people/full-name")).fullNameOf(op.to), op.body);
      // The sent message kept (its link, a badge) and named on the todo — so it's known it went out.
      if (r.message) saveTeamsMessages([r.message]);
      const at = formatDateTime(r.message?.sentAt ?? Date.now());
      return {
        what: [
          r.newChat ? t("Teams message sent to {to} (new chat)", { to: r.to }) : t("Teams message sent to {to}", { to: r.to }),
          r.message ? `: ${r.message.link}` : "",
          r.away ? ` — ${t("note: {away}", { away: r.away })}` : "",
        ].join(""),
        ref: r.message ? `teams:${r.message.key}` : undefined,
        todoNote: `Teams message sent to ${r.to} on ${at}${r.away ? ` (${r.away})` : ""}.`,
      };
    }
