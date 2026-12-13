import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * Reading your Confluence (Server / Data Center): pages found by words or CQL, a page's text — as you, with the address and the personal
 * access token this account keeps (Settings → Secrets: CONFLUENCE_URL, CONFLUENCE_PERSONAL_TOKEN — the Team setup's Jira & Confluence step
 * makes the token). A connection of the kernel's, like Jira's (docs/zeff-kernel.md, "The line"): what a plugin's flow reads Confluence
 * with (the Compliance plugin gathers its rules so). Only reads; the token is never in an answer. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const num = (v: unknown, dflt: number, min: number, max: number) => Math.min(max, Math.max(min, Number(v) || dflt));

type Site = { base: string; token: string };

async function site(): Promise<Site> {
  const { getSecret } = await import("@/kernel/secrets");
  const base = getSecret("CONFLUENCE_URL").trim().replace(/\/+$/, "");
  const token = getSecret("CONFLUENCE_PERSONAL_TOKEN").trim();
  if (!/^https?:\/\//.test(base) || !token) throw new Error("Confluence isn't connected: its address and token (Settings → Secrets: CONFLUENCE_URL, CONFLUENCE_PERSONAL_TOKEN — the Team setup's Jira & Confluence step makes the token).");
  return { base, token };
}

async function get(s: Site, path: string): Promise<Record<string, unknown>> {
  const r = await fetch(`${s.base}${path}`, { headers: { authorization: `Bearer ${s.token}`, accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  if (r.status === 401 || r.status === 403) throw new Error(`Confluence refused the token (${r.status}) — make it again (Team setup: Jira & Confluence) or set it under Settings → Secrets.`);
  if (!r.ok) throw new Error(`Confluence answered ${r.status} for ${path.split("?")[0]}.`);
  return (await r.json()) as Record<string, unknown>;
}

/** A page's storage format (XHTML) as plain text: its tables and lists on lines of their own. */
async function textOf(html: string): Promise<string> {
  const { htmlToText } = await import("@/lib/web/read");
  return htmlToText(html.replace(/<ac:[^>]*\/>/g, " ").replace(/<\/?(ac|ri):[^>]*>/g, " ")).text;
}

type Page = { id: string; title: string; url: string; space: string; updated: string; excerpt: string; text?: string };

async function pageOf(s: Site, r: Record<string, unknown>, withText: boolean, cap: number): Promise<Page> {
  const links = (r._links ?? {}) as { webui?: string };
  const space = (r.space ?? {}) as { name?: string; key?: string };
  const version = (r.version ?? {}) as { when?: string };
  const body = ((r.body ?? {}) as { storage?: { value?: string } }).storage?.value ?? "";
  const text = withText && body ? (await textOf(body)).slice(0, cap) : undefined;
  return {
    id: String(r.id ?? ""),
    title: str(r.title, 300),
    url: links.webui ? `${s.base}${links.webui}` : `${s.base}/pages/viewpage.action?pageId=${r.id}`,
    space: str(space.name ?? space.key, 200),
    updated: str(version.when, 30).slice(0, 10),
    excerpt: str(r.excerpt, 400),
    ...(text !== undefined ? { text } : {}),
  };
}

/** Words → CQL: pages whose title or text has one of them (Confluence ranks them). */
const cqlOf = (words: string): string => {
  const list = words.split(/[,;\n]+/).map((w) => w.trim().replace(/["\\]/g, "")).filter(Boolean).slice(0, 20);
  if (!list.length) throw new Error("words: what to look for (several, separated by commas), or cql.");
  return `type = page AND (${list.map((w) => `title ~ "${w}" OR text ~ "${w}"`).join(" OR ")})`;
};

export const CONFLUENCE_ACTIONS: FlowAction[] = [
  {
    name: "confluence.search",
    view: "auto",
    group: "confluence",
    label: "Confluence: pages found",
    summary:
      "Pages of your Confluence that match words (several, separated by commas: in their title or text) or a CQL query — as you, with this account's Confluence token. text=true: each page's text too (cut at maxChars over all of them) and a digest — all of them as one text, for an AI prompt.",
    input: [
      f("words", "text", { help: "Compliance, Datenschutz, Copilot …" }),
      f("cql", "text", { help: "Instead of words: a CQL query (type = page AND space = HR …)" }),
      f("limit", "number", { help: "At most this many pages (20; 50 at most)" }),
      f("text", "boolean", { help: "Each page's text too, and the digest" }),
      f("maxChars", "number", { help: "The texts together at most (100000; 300000 at most)" }),
    ],
    output: "{ count, results: [{ id, title, url, space, updated, excerpt, text? }], digest? }",
    run: async (i) => {
      const s = await site();
      const cql = str(i.cql, 2000) || cqlOf(str(i.words, 2000));
      const limit = num(i.limit, 20, 1, 50);
      const withText = i.text === true || i.text === "true";
      const max = num(i.maxChars, 100000, 1000, 300000);
      const data = await get(s, `/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=space,version${withText ? ",body.storage" : ""}`);
      const rows = (Array.isArray(data.results) ? data.results : []) as Record<string, unknown>[];
      const cap = Math.max(2000, Math.floor(max / Math.max(1, rows.length)));
      const results = await Promise.all(rows.map((r) => pageOf(s, r, withText, cap)));
      if (!withText) return { count: results.length, results };
      let left = max;
      const parts: string[] = [];
      for (const p of results) {
        if (left <= 0) break;
        const part = `## ${p.title}\n${p.url}${p.updated ? ` · ${p.updated}` : ""}${p.space ? ` · ${p.space}` : ""}\n\n${p.text ?? ""}`.slice(0, left);
        parts.push(part);
        left -= part.length;
      }
      return { count: results.length, results, digest: parts.join("\n\n---\n\n") };
    },
  },
  {
    name: "confluence.page",
    view: "auto",
    group: "confluence",
    label: "Confluence: a page's text",
    summary: "One page of your Confluence by its id (or its address with pageId=…): title, address, space, when it changed, its text (at most maxChars) — as you.",
    input: [f("id", "text", { required: true, help: "The page's id, or its address" }), f("maxChars", "number", { help: "At most (60000; 300000 at most)" })],
    output: "{ id, title, url, space, updated, text }",
    run: async (i) => {
      const s = await site();
      const raw = str(i.id, 600);
      const id = /^\d+$/.test(raw) ? raw : (/[?&]pageId=(\d+)/.exec(raw)?.[1] ?? /\/pages\/(\d+)/.exec(raw)?.[1] ?? "");
      if (!id) throw new Error("id: a page's id (digits), or its address with pageId=….");
      const r = await get(s, `/rest/api/content/${id}?expand=space,version,body.storage`);
      return pageOf(s, r, true, num(i.maxChars, 60000, 1000, 300000));
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:confluence", CONFLUENCE_ACTIONS);
