/** A worker's question with the answers it offers (multiple choice): kept in the question's own text, one "▸ answer" line each — readable wherever the question shows. */
const MARK = "▸ ";

export function withOptions(question: string, options?: string[]): string {
  const opts = (options ?? []).map((o) => o.trim().replace(/\s+/g, " ")).filter(Boolean).slice(0, 6);
  return opts.length ? `${question.trim()}\n${opts.map((o) => `${MARK}${o}`).join("\n")}` : question.trim();
}

export function splitOptions(text: string): { question: string; options: string[] } {
  const lines = text.trim().split("\n");
  const options: string[] = [];
  while (lines.length > 1 && lines[lines.length - 1].startsWith(MARK)) options.unshift(lines.pop()!.slice(MARK.length).trim());
  return { question: lines.join("\n").trim(), options };
}
