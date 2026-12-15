/**
 * A merge request given to a colleague (its assignee set): a Teams message draft appears as a suggested action on the ticket row —
 * to the assignee, or, when its project has a Teams chat for merge requests (Code settings → the repo), into that chat, still greeting
 * the assignee. It is sent only after your click (another recipient can be picked there); assigning the same merge request again
 * updates that draft instead of adding another.
 */
export async function noteMrAssigned(rowId: number, project: string, iid: number, assignee: { name: string } | null | undefined, url: string): Promise<void> {
  const who = assignee?.name?.trim();
  if (!who || !iid) return;
  const { gitlabItemsByKeys } = await import("@/lib/gitlab/store");
  const item = [...gitlabItemsByKeys([`mr:${project}!${iid}`]).values()][0];
  const ticket = /\b[A-Z][A-Z0-9]+-\d+\b/.exec(`${item?.title ?? ""} ${item?.branch ?? ""}`.toUpperCase())?.[0] ?? "";
  const first = who.split(/\s+/)[0];
  const ref = [ticket, `!${iid}${item?.title ? `: ${item.title}` : ""}`].filter(Boolean).join(" ");
  const body = `Hi ${first}, ${ref} kann noch einmal angeschaut werden: ${url}`;
  const source = `mr-assigned:${project}!${iid}`;
  // (the project's chat — the repo whose GitLab project it is)
  const { listRepos } = await import("@/lib/repos");
  const { repoMrChat } = await import("@/plugins/teams/mr-chat");
  const repo = listRepos().find((r) => r.gitlabProject === project);
  const chat = repo ? repoMrChat(repo.id) : null;
  const { addRowActionSuggestion } = await import("./row-actions");
  await addRowActionSuggestion(
    rowId,
    chat ? { type: "teams-message", to: chat.name, chat: chat.chat, body } : { type: "teams-message", to: who, body },
    source,
    `The merge request was assigned; a Teams message draft is ready.`,
  );
}
