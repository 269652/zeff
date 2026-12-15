import type { FlowAction } from "../workspace/flows/actions";

/**
 * A plugin chat's autopilot (lib/work/chat-autopilot.ts) for views and flows: where it stands — on or off, its budget, the tokens of the
 * last hour, what it does now — and switching it, its budget set. Server only.
 */
const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));

export const CHAT_AUTOPILOT_FLOW_ACTIONS: FlowAction[] = [
  {
    name: "chat.autopilot",
    view: "auto",
    group: "work",
    label: "Where a chat's autopilot stands",
    summary:
      "A conversation of a plugin's chat (chat: <plugin>.<id>, key) going on by itself: whether it is on, its budget (tokens per hour), the tokens of the last hour and of all its runs (new input, cache written, output), what it does now (off, starting, working, waiting, asking — waits for your answer —, budget — spent, again at nextAt —, stopped, failed) and why.",
    input: [
      { name: "chat", type: "text", required: true },
      { name: "key", type: "text", required: true },
    ],
    output: "{ on, tokensPerHour, usedLastHour, usedTotal, state, note, at, nextAt, available }",
    run: async (i) => (await import("@/lib/work/chat-autopilot")).autopilotOf(str(i.chat), str(i.key)),
  },
  {
    name: "chat.autopilot-set",
    view: "click",
    group: "work",
    label: "Switch a chat's autopilot",
    summary:
      "A conversation of a plugin's chat (chat, key) set to go on by itself (on: true) or not (false), and its budget in tokens per hour (tokensPerHour, 10 000 to 50 000 000). Switched on, it begins within a minute, the hour counted from then; a chat not begun yet begins with it. Its plugin must bring an autopilot for the chat (manifest chats[].autopilot).",
    input: [
      { name: "chat", type: "text", required: true },
      { name: "key", type: "text", required: true },
      { name: "on", type: "text", help: "true | false — left out: as it is" },
      { name: "tokensPerHour", type: "number" },
    ],
    output: "{ on, tokensPerHour, usedLastHour, usedTotal, state, note, at, nextAt }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      if (ctx.dryRun) return { dryRun: true };
      const on = str(i.on) === "true" ? true : str(i.on) === "false" ? false : undefined;
      const tokens = i.tokensPerHour === undefined || i.tokensPerHour === null || i.tokensPerHour === "" ? undefined : Number(i.tokensPerHour);
      return (await import("@/lib/work/chat-autopilot")).setAutopilot(str(i.chat), str(i.key), { on, tokensPerHour: tokens });
    },
  },
];
