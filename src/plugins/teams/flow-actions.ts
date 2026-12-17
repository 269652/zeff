import type { FlowAction } from "@/plugins/workspace/flows/actions";

/**
 * What a Teams port's sync flow needs of Zeff around its scraper (the driver lambda teams.driver, kept in the plugin): how Teams is read
 * (Microsoft's API — the kernel's — or the automation Chrome), and what it brought kept, the sync noted for the Teams page. And a project's
 * Teams chat for its merge requests (Code settings → a repo): the group chats to pick from, the one picked. Server only.
 */
export const TEAMS_FLOW_ACTIONS: FlowAction[] = [
  {
    name: "teams.send",
    group: "teams",
    label: "Send a Teams message",
    summary: "Sends a message in Teams — to a person (their name: a chat with them, a new one if there is none) or to a group chat (its id). Changes Teams: the flow needs “send”; a view only on your click (a <draft>, a button).",
    input: [
      { name: "to", type: "text", help: "The person, by name (or the chat's name, with chat)" },
      { name: "chat", type: "text", help: "A group chat's id, instead of a person" },
      { name: "body", type: "text", required: true, help: "The message" },
    ],
    output: "{ done } — what happened, in words",
    needs: ["send"],
    writes: true,
    view: "click",
    run: async (i, ctx) => {
      ctx.may("send");
      const to = String(i.to ?? "").trim();
      const chat = String(i.chat ?? "").trim();
      const body = String(i.body ?? "").trim();
      if (!body) throw new Error("The message is empty.");
      if (!to && !chat) throw new Error("Whom to? Give a person (to) or a chat (chat).");
      const op = { type: "teams-message" as const, to, body, ...(chat ? { chat } : {}) };
      if (ctx.dryRun) return { dryRun: true, would: op };
      const r = await (await import("./run")).runTeamsMessage(op);
      return { done: r.what };
    },
  },
  {
    name: "teams.settings",
    group: "teams",
    label: "How Teams is read",
    summary: "How Teams is read: api (Microsoft Graph with your sign-in) or cdp (the automation Chrome), and how far back its chats go.",
    input: [],
    output: "{ via, pmDays, chatDays }",
    run: async () => ({ via: (await import("@/lib/connectors/store")).driverOf("teams"), pmDays: 90, chatDays: 3 }),
  },
  {
    name: "teams.keep",
    group: "teams",
    label: "Keep what was read from Teams",
    summary: "Teams messages a reader brought, kept (the inbox, the chats, the todos found in them read them); how the sync went is noted for the Teams page. A reader that failed says so (ok: false, message) — a sign-in it wants is asked of you. Needs the flow's sync permission for teams.",
    input: [{ name: "messages", type: "json" }, { name: "ok", type: "boolean" }, { name: "message", type: "text" }],
    output: "{ ok, message }",
    writes: true,
    needs: ["sync"],
    run: async (i, ctx) => {
      if (!(ctx.perms.sync ?? []).includes("teams")) throw new Error("This flow may not keep Teams' messages — grant “teams” under the flow's permissions (sync).");
      if (ctx.dryRun) return { ok: true, message: "dry run" };
      const store = await import("@/lib/teams/store");
      const { clearAttention, needsSignIn, raiseLogin } = await import("@/lib/attention");
      const { t } = await import("@/lib/i18n/server");
      const note = (ok: boolean, message: string) => {
        store.updateTeamsSettings({ lastSyncAt: new Date().toISOString(), lastResult: message, lastOk: ok });
        return { ok, message };
      };
      if (i.ok === false || i.ok === "false") {
        const message = String(i.message ?? "").slice(0, 300);
        if (needsSignIn(message)) raiseLogin("teams", message);
        return note(false, message);
      }
      const { added, total } = store.saveTeamsMessages(Array.isArray(i.messages) ? (i.messages as never[]) : []);
      clearAttention("login:teams");
      // What the new ones ask of you: todos (a ticket asked for: its draft on it) — in the background.
      if (added) void import("./todo-review").then((m) => m.reviewTeamsForTodos()).catch((e) => console.error("[teams-todos]", e));
      return note(true, t("{added} new · {total} in all", { added, total }));
    },
  },
  {
    name: "teams.mr-chats",
    group: "teams",
    label: "Teams chats for merge requests",
    summary:
      "The Teams group chats Zeff has read messages from (id, name — the latest first; not a team's channel, not a meeting's chat) and, per repo, the one an assigned merge request's message goes into (a repo not named: to the merge request's assignee).",
    input: [],
    output: "{ chats: [{ id, name }], repos: { <repo id>: { chat, name } } }",
    run: async () => {
      const { teamsGroupChats } = await import("@/lib/teams/store");
      const { listRepos } = await import("@/lib/repos");
      const { repoMrChat } = await import("./mr-chat");
      const repos: Record<string, { chat: string; name: string }> = {};
      for (const r of listRepos()) {
        const c = repoMrChat(r.id);
        if (c) repos[String(r.id)] = c;
      }
      return { chats: teamsGroupChats().map((c) => ({ id: c.id, name: c.name })), repos };
    },
  },
  {
    name: "teams.mr-chat-set",
    group: "teams",
    label: "Set a repo's Teams chat for merge requests",
    summary:
      "Where the message for an assigned merge request of this repo goes: into a group chat (its id, as teams.mr-chats lists it — it still greets the assignee) or, chat empty, to the assignee. Sent only after your click on the draft. Needs the “api” permission.",
    input: [{ name: "repo", type: "number", required: true }, { name: "chat", type: "text" }],
    output: "{ chat, name, message }",
    writes: true,
    needs: ["api"],
    run: async (i, ctx) => {
      ctx.may("api");
      const { t } = await import("@/lib/i18n/server");
      const { listRepos } = await import("@/lib/repos");
      const repo = Number(i.repo);
      if (!listRepos().some((r) => r.id === repo)) throw new Error(t("That repo isn't there any more."));
      if (ctx.dryRun) return { dryRun: true };
      const set = await (await import("./mr-chat")).setRepoMrChat(repo, String(i.chat ?? "").trim());
      return { chat: set?.chat ?? "", name: set?.name ?? "", message: set ? t("Merge requests go to {name} now.", { name: set.name }) : t("Merge requests go to their assignee now.") };
    },
  },
];
