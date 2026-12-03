/** The links of a how-to-test text (Markdown): each web link once, by its name, with what stands after it on its line. Pure. */
export type TestLink = { label: string; href: string; note: string };

export function testLinks(text: string): TestLink[] {
  const out = new Map<string, TestLink>();
  for (const line of text.split(/\r?\n/)) {
    const found = [...line.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)];
    for (const m of found) {
      // (a note only where the line holds one link — what follows it after a dash or a colon)
      const note = found.length === 1 ? line.slice(m.index + m[0].length).replace(/^\s*[—–:-]\s*/, "").trim() : "";
      if (!out.has(m[2])) out.set(m[2], { label: m[1].replace(/[`*]/g, ""), href: m[2], note: note.replace(/[`*]/g, "") });
    }
  }
  return [...out.values()];
}
