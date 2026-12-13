import { getSqlite } from "@/db";
import { memoGet, memoSet } from "@/lib/ai/memo";
import { cleanLinks, linksInText, type FoundLink } from "@/lib/mail/links";

/**
 * A mail's links (lib/mail/links.ts): from its text as Zeff keeps it; an Outlook mail whose kept text has none (its list shows only the
 * first lines — a course reminder's button isn't in them) is opened by its message id in the automation Chrome and its links read there
 * (the Outlook driver's outlook_links: opening it this way doesn't mark it read, and an unread one is marked unread again after all). What
 * was read is kept 30 days — a mail is opened once, and only as many at a time as the caller allows. Server only.
 */

const MEMO = "mail.links";
const KEEP_MS = 30 * 864e5;

/** Outlook's mails are the ones without another source's prefix (IMAP, Gmail, WhatsApp, Signal). */
const fromOutlook = (convId: string) => !/^(imap|gmail|wa|sg):/.test(convId);

/** How many mails may still be opened for their links in this run (each takes a few seconds in the automation Chrome). */
export type OpenBudget = { opens: number };

export async function mailLinks(key: string, budget: OpenBudget): Promise<FoundLink[]> {
  const row = getSqlite().prepare("select conv_id as convId, preview, body, attach_ref as ref, unread from emails where key = ?").get(key) as
    | { convId: string; preview: string | null; body: string | null; ref: string | null; unread: number }
    | undefined;
  if (!row) return [];
  const kept = linksInText(`${row.body ?? ""}\n${row.preview ?? ""}`);
  if (kept.length || !row.ref || !fromOutlook(row.convId)) return kept;
  const known = memoGet<FoundLink[]>(MEMO, key, row.ref, KEEP_MS);
  if (known) return known;
  if (budget.opens <= 0) return [];
  budget.opens--;
  try {
    const args = { ref: row.ref, wasUnread: !!row.unread, restoreUnread: true };
    const { driverOf } = await import("@/lib/connectors/store");
    let out: unknown;
    // Outlook through Microsoft Graph: the body read there, no mail opened; else the driver in the automation Chrome.
    if (driverOf("outlook-mail") === "api") out = await (await import("@/lib/microsoft/mail-api")).outlookApiCall("outlook_links", args);
    else {
      const { runDriver } = await import("@/plugins/drivers");
      const { resultToPayload } = await import("@/lib/mcp/stdio");
      out = await runDriver("outlook", "Outlook: a mail's links", async (call) => resultToPayload(await call("outlook_links", args)), 120000);
    }
    const { driverJson } = await import("@/lib/mcp/stdio");
    const data = driverJson(out) as { links?: { href?: string; text?: string }[] } | null;
    if (!data || !Array.isArray(data.links)) throw new Error(typeof out === "string" ? out.slice(0, 300) : "Outlook returned no links list.");
    const links = cleanLinks(data.links.map((l) => ({ url: String(l.href ?? ""), text: String(l.text ?? "") })));
    memoSet(MEMO, key, row.ref, links);
    return links;
  } catch (e) {
    // (Visible to Zeff: the driver's tool, the mail it was asked for — the assistant can mend the driver lambda when Outlook changed.)
    const { recordProblem } = await import("@/lib/problems");
    recordProblem({
      kind: "lambda",
      ref: "outlook.driver:outlook_links",
      title: "Reading a mail's links in Outlook failed",
      error: e instanceof Error ? e.message : String(e),
      detail: { input: `outlook_links for the mail ${key}`, note: "The Outlook driver opens the mail by its id (/mail/deeplink/read/<id>) and reads the links in its message body." },
      owner: { layer: "app", plugin: "outlook-mail-ext", part: "lambda outlook.driver" },
    });
    return [];
  }
}
