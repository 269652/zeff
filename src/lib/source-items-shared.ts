/**
 * A thing a connector reads — a pull request, an issue, a task, a message elsewhere — as the source a todo made for it shows: what
 * it is, where it opens, who and when, a few lines of it, its state there. Kept by its ref (the todo's: "github:pr:owner/repo#12"),
 * written by the connector's flow (todos.add-by-ref) and read where a todo shows what it came from. Client-safe: the type only.
 */
export type SourceItemView = {
  /** The ref a todo carries for it. */
  ref: string;
  /** Where it lives, in a word: "GitHub", "Linear". */
  site: string;
  title: string;
  /** Where it opens (http or https only). */
  url: string | null;
  author: string | null;
  /** When it was written or last changed there (ISO). */
  at: string | null;
  /** A few lines of it: its description, the comment that names you. */
  excerpt: string;
  /** Its state there, in a word: "open", "review requested", "merged", "closed". */
  state: string | null;
  updatedAt: string;
};

/** Done where it lives (its state says so) — a source shown as dealt with. */
export const sourceItemDone = (i: SourceItemView): boolean => /^(closed|merged|done|completed|resolved|archived)$/i.test(i.state ?? "");
