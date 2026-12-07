/**
 * Who a short name is: "Oliver" as a todo or an action names them is the person Zeff knows by it ("Oliver Boettcher" — the same match that
 * links the name on the todo). What goes out to Teams or Jira is that full name: theirs find someone by it, not by a first name. Not one of
 * them, or more than one: as written. Server only.
 */
export async function fullNameOf(name: string): Promise<string> {
  const s = String(name ?? "").trim();
  if (!s || s.includes("@")) return s;
  try {
    const { buildPeopleIndex, mentionMatcher, splitMentions } = await import("./mentions");
    const { listPeople } = await import("./store");
    const m = mentionMatcher(buildPeopleIndex(listPeople()));
    const found = [...new Map(splitMentions(s, m).flatMap((x) => (x.person ? [[x.person.id, x.person.name] as const] : []))).values()];
    return found.length === 1 ? found[0] : s;
  } catch {
    return s; // (no People plugin)
  }
}
