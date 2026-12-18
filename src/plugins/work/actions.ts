/**
 * The Work plugin's actions: handing a todo to a worker with an instruction, and the delivery
 * steps Zeff makes after an implementation (commit, push, merge into main). Client-safe.
 */
import { action, EN, str } from "../actions/types";

/** The operation types this plugin brings (an entry per `type`); the core's TodoOp is the union of all plugins'. */
declare module "@/lib/todos/shared" {
  interface TodoOpMap {
  /** The todo handed to a worker (Code tab) with this instruction. */
  "work-instruct": { instruction: string };
  /** An agent job back into implementation with new requests (a comment on its ticket asked for more): its next round, checked again. */
  "job-rework": { row: number; ticket: string; instruction: string; by?: string; /** The round without code review and QA: straight back to you. */ skip?: boolean };
  /**
   * A merge request's review posted to it as a comment (the agents board's checkers' reports — job-review.ts): GitLab by Zeff (its
   * pictures uploaded), another host through its plugin's flow (`flow`, run with { …input, body, files }). `edited`: your text, posted as
   * you wrote it (else written anew from the reports when it runs); `removed`: screenshots you left out.
   */
  "mr-report": { row: number; host: "gitlab" | "github"; ref: string; url: string; project: string; iid: number; body: string; files: string[]; flow?: string; input?: Record<string, unknown>; edited?: boolean; removed?: string[] };
  // Delivery (Zeff makes these after an implementation; not in the AI's dictionary):
  "git-push": { repo: string; branch: string; remote: string; target: string; title?: string; description?: string };
  "git-merge-main": { repo: string; branch: string; target: string };
  /** Uncommitted changes (these files) committed on a feature branch (made from where the checkout is, when it's another). */
  "git-commit-branch": { repo: string; branch: string; files: string[]; message: string; target: string };
  }
}

export const WORK_ACTIONS = [
  action({
    type: "work-instruct",
    plugin: "work",
    label: "Hand to Copilot",
    verb: "To Copilot",
    offer: {
      when: "Etwas, das ein KI-Worker im Repo oder mit den Daten selbst erledigen kann: etwas umsetzen oder fixen (auf einem Feature-Branch, danach testest du), etwas im Code nachsehen und berichten, einen Text, eine Antwort oder ein Konzept ausarbeiten. Die Anweisung ist konkret und vollständig — was genau, wo, woran man erkennt, dass es fertig ist.",
      fields: { instruction: "die fertige Anweisung an den Worker (Du-Form, konkret, mit Ticket-Key, 1–5 Sätze)" },
      example: {
        type: "work-instruct",
        instruction: "Prüf in PROJ-415, ob die VideoHub-Migration Videos ohne Poster-Bild überspringt, und berichte, welche Datensätze betroffen sind — nichts ändern.",
      },
    },
    clean: (o) => (str(o.instruction) ? { type: "work-instruct", instruction: str(o.instruction).slice(0, 4000) } : null),
    title: (op, t = EN) => t("To Copilot: {instruction}", { instruction: `${op.instruction.slice(0, 60)}${op.instruction.length > 60 ? "…" : ""}` }),
    note: (op, t = EN) => ({ heading: t("Hand to Copilot (Code tab)"), detail: null, body: op.instruction }),
  }),
  action({
    type: "job-rework",
    plugin: "work",
    label: "Back into implementation",
    verb: "Implement",
    // (Zeff makes it, from a new comment on a job's ticket — comment-triage.ts; not in the AI's dictionary: it doesn't know the job)
    clean: (o) => (Number.isInteger(Number(o.row)) && str(o.ticket) && str(o.instruction) ? { type: "job-rework", row: Number(o.row), ticket: str(o.ticket), instruction: str(o.instruction).slice(0, 12000), by: str(o.by) || undefined, ...(o.skip === true ? { skip: true } : {}) } : null),
    title: (op, t = EN) => t("Back into implementation with the new requests{by}", { by: op.by ? ` (${op.by})` : "" }),
    note: (op, t = EN) => ({ heading: t("The agent job implements the new requests"), detail: t("{ticket}: its next round — checked again", { ticket: op.ticket }), body: op.instruction }),
  }),
  action({
    type: "mr-report",
    plugin: "work",
    label: "Post the review to the merge request",
    verb: "Post",
    comms: true,
    // (Zeff makes it, when the agents board's checkers are through with a merge request — not in the AI's dictionary)
    clean: (o) => {
      const host = o.host === "github" ? "github" : o.host === "gitlab" ? "gitlab" : null;
      const flow = str(o.flow);
      return host && Number.isInteger(Number(o.row)) && Number(o.iid) > 0 && str(o.url) && str(o.body)
        ? {
            type: "mr-report",
            row: Number(o.row),
            host,
            ref: str(o.ref) || `!${Number(o.iid)}`,
            url: str(o.url),
            project: str(o.project),
            iid: Number(o.iid),
            body: str(o.body).slice(0, 60000),
            files: Array.isArray(o.files) ? (o.files as unknown[]).map(String).filter(Boolean).slice(0, 12) : [],
            ...(flow ? { flow, input: o.input && typeof o.input === "object" && !Array.isArray(o.input) ? (o.input as Record<string, unknown>) : {} } : {}),
            ...(o.edited === true ? { edited: true } : {}),
            ...(Array.isArray(o.removed) && o.removed.length ? { removed: (o.removed as unknown[]).map(String).filter(Boolean).slice(0, 50) } : {}),
          }
        : null;
    },
    title: (op, t = EN) => (op.files.length ? t("Post the review in {ref} + {n} screenshot(s)", { ref: op.ref, n: op.files.length }) : t("Post the review in {ref}", { ref: op.ref })),
    note: (op, t = EN) => ({ heading: t("Review for {ref}", { ref: op.ref }), detail: op.url, body: op.body }),
  }),
  action({
    type: "git-push",
    plugin: "work",
    label: "Push branch",
    verb: "Push",
    delivery: true,
    clean: (o) =>
      str(o.repo) && str(o.branch) && str(o.remote)
        ? { type: "git-push", repo: str(o.repo), branch: str(o.branch), remote: str(o.remote), target: str(o.target) || "main", title: str(o.title) || undefined, description: str(o.description) || undefined }
        : null,
    title: (op, t = EN) => (op.branch === op.target && op.remote === op.target ? t("Push {target}", { target: op.target }) : t("Push {branch} as {remote}", { branch: op.branch, remote: op.remote })),
    note: (op, t = EN) => ({ heading: t("Push branch"), detail: `${op.branch} → origin/${op.remote}`, body: null }),
  }),
  action({
    type: "git-merge-main",
    plugin: "work",
    label: "Merge into the main branch",
    verb: "Merge",
    delivery: true,
    clean: (o) => (str(o.repo) && str(o.branch) ? { type: "git-merge-main", repo: str(o.repo), branch: str(o.branch), target: str(o.target) || "main" } : null),
    title: (op, t = EN) => t("Merge {branch} into {target}", { branch: op.branch, target: op.target }),
    note: (op, t = EN) => ({
      heading: t("Merge into {target}", { target: op.target }),
      detail: t("{branch} → {target}", { branch: op.branch.replace(/^origin\//, ""), target: op.target }),
      body: null,
    }),
  }),
  action({
    type: "git-commit-branch",
    plugin: "work",
    label: "Commit changes",
    verb: "Commit",
    delivery: true,
    clean: (o) =>
      str(o.repo) && str(o.branch) && Array.isArray(o.files) && o.files.length
        ? { type: "git-commit-branch", repo: str(o.repo), branch: str(o.branch), files: o.files.map(str).filter(Boolean).slice(0, 500), message: str(o.message) || str(o.branch), target: str(o.target) || "main" }
        : null,
    title: (op, t = EN) => (op.files.length === 1 ? t("Commit 1 file on {branch}", { branch: op.branch }) : t("Commit {n} files on {branch}", { n: op.files.length, branch: op.branch })),
    note: (op, t = EN) => ({
      heading: op.files.length === 1 ? t("Commit 1 file") : t("Commit {n} files", { n: op.files.length }),
      detail: t("on {branch}: “{message}”", { branch: op.branch, message: op.message }),
      body: null,
      files: op.files,
    }),
  }),
];
