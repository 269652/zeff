/**
 * A merge request given to a colleague (its assignee set): a Teams message draft appears as a suggested action on the ticket row.
 * It is sent only after your click; assigning the same merge request again updates that draft instead of adding another.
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
  const { addRowActionSuggestion } = await import("./row-actions");
  await addRowActionSuggestion(
    rowId,
    { type: "teams-message", to: who, body },
    source,
    `The merge request was assigned; a Teams message draft is ready.`,
  );
}
