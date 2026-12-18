import { db } from "./db";

/**
 * Searching: the chunks by their words, headings, page titles and the page's concepts (what
 * Copilot says it's about, in other words — so a search finds it by meaning too), ranked by BM25;
 * by page, each with its best passage. And the entities by name, aliases and summary, each with
 * what it's related to. (Vector search can join in here later, merged by rank.)
 */

export const STOP = new Set(
  "der die das und oder aber den dem des ein eine einer eines einem einen ist sind war wird werden wurde mit von vom zum zur für fur auf aus bei nach über uber unter vor im in an am als auch noch nur nicht kein keine wie was wer wo wann warum dass daß es er sie wir ihr ich du man sich so zu um bis durch ob wenn dann da hier dort mal schon mehr sehr soll sollen kann können muss müssen hat haben the and or of to in on for with from by at is are was be this that these those it as an a not no can could should would will what which who how when where why do does did have has had into about please bitte".split(
    " ",
  ),
);

/** A search's words as an FTS5 query: each word (and what it starts) — any of them; ticket keys as they are. */
export function ftsQuery(text: string, max = 24): string | null {
  const raw = (text.match(/[\p{L}\p{N}][\p{L}\p{N}_.-]*/gu) ?? []).map((w) => w.replace(/[._-]+$/, ""));
  // A name and its number apart ("CMS 11") is also the one word ("CMS 11").
  const joined = raw.flatMap((w, i) => (i && /^\d{1,3}$/.test(w) && /^\p{L}{2,}$/u.test(raw[i - 1]) ? [`${raw[i - 1]}${w}`] : []));
  const words = [...joined, ...raw].filter((w) => (w.length >= 3 || /\d/.test(w)) && w.length >= 2 && !STOP.has(w.toLowerCase()));
  const uniq = [...new Map(words.map((w) => [w.toLowerCase(), w])).values()].slice(0, max);
  if (!uniq.length) return null;
  return uniq.map((w) => (/^[A-Z][A-Z0-9]+-\d+$/.test(w) ? `"${w}"` : `"${w.replace(/"/g, "")}"*`)).join(" OR ");
}

export type PageHit = { id: string; title: string; space: string; url: string; summary: string | null; snippet: string; heading: string; score: number; updatedAt: string | null };
export type EntityHit = { id: number; name: string; type: string; summary: string; aliases: string[]; pages: number; related: { name: string; rel: string; dir: "out" | "in"; fact: string }[] };

/** The pages a search finds, best first — each once, with its best passage (⟦…⟧ marks the words found). */
export function searchPages(q: string, limit = 8): PageHit[] {
  const query = ftsQuery(q);
  if (!query) return [];
  const rows = db()
    .prepare(
      `select f.page_id, f.chunk_id, bm25(chunks_fts, 1.5, 1.5, 1.0, 0.5) as rank,
              snippet(chunks_fts, 2, '⟦', '⟧', ' … ', 24) as snip, f.heading
         from chunks_fts f where chunks_fts match ? order by rank limit ?`,
    )
    .all(query, limit * 6) as { page_id: string; chunk_id: number; rank: number; snip: string; heading: string }[];
  const best = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!best.has(r.page_id)) best.set(r.page_id, r);
  const ids = [...best.keys()].slice(0, limit);
  if (!ids.length) return [];
  const pages = new Map(
    (db().prepare(`select id, title, space, url, summary, updated_at from pages where id in (${ids.map(() => "?").join(",")})`).all(...ids) as { id: string; title: string; space: string; url: string; summary: string | null; updated_at: string | null }[]).map((p) => [p.id, p]),
  );
  return ids.flatMap((id) => {
    const p = pages.get(id);
    const r = best.get(id)!;
    return p ? [{ id, title: p.title, space: p.space, url: p.url, summary: p.summary, snippet: r.snip, heading: r.heading, score: -r.rank, updatedAt: p.updated_at }] : [];
  });
}

export type ChunkHit = { id: number; pageId: string; title: string; url: string; heading: string; text: string };

/**
 * The chunks a search finds (for an answer's sources), best first: BM25 over the 60 best, then
 * re-ranked by how many of the searched words each holds (a passage with "CMS 11", "Login" and
 * "Credentials" beats one with only one of them, short or not).
 */
export function searchChunks(q: string, limit = 10): ChunkHit[] {
  const query = ftsQuery(q, 32);
  if (!query) return [];
  const rows = db()
    .prepare(
      `select c.id, f.page_id pageId, p.title, p.url, c.heading, c.text, bm25(chunks_fts, 1.5, 1.5, 1.0, 0.5) rank
         from chunks_fts f join chunks c on c.id = f.chunk_id join pages p on p.id = f.page_id
        where chunks_fts match ? order by rank limit 60`,
    )
    .all(query) as (ChunkHit & { rank: number })[];
  const terms = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1].toLowerCase());
  const covers = (r: ChunkHit) => {
    const hay = `${r.title} ${r.heading} ${r.text}`.toLowerCase();
    return terms.filter((t) => hay.includes(t)).length;
  };
  return rows
    .map((r, i) => ({ r, score: covers(r) * 2 + 1 / (i + 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ r }) => ({ id: r.id, pageId: r.pageId, title: r.title, url: r.url, heading: r.heading, text: r.text }));
}

/** The entities a search finds, with what they're related to (both ways). */
export function searchEntities(q: string, limit = 6): EntityHit[] {
  const query = ftsQuery(q);
  if (!query) return [];
  const rows = db()
    .prepare(
      `select e.id, e.name, e.type, e.summary, e.aliases, (select count(*) from entity_pages ep where ep.entity_id = e.id) pages
         from entities_fts f join entities e on e.id = f.entity_id
        where entities_fts match ? order by bm25(entities_fts, 5.0, 3.0, 1.0) limit ?`,
    )
    .all(query, limit) as { id: number; name: string; type: string; summary: string; aliases: string; pages: number }[];
  return rows.map((e) => ({ ...e, aliases: JSON.parse(e.aliases) as string[], related: relatedOf(e.id) }));
}

export function relatedOf(id: number, limit = 12): EntityHit["related"] {
  const out = db()
    .prepare(
      `select e.name, r.rel, 'out' dir, r.fact from relations r join entities e on e.id = r.dst where r.src = ?
       union all
       select e.name, r.rel, 'in' dir, r.fact from relations r join entities e on e.id = r.src where r.dst = ?
       limit ?`,
    )
    .all(id, id, limit) as EntityHit["related"];
  return out;
}

/** An entity in full: what it is, its relations, the pages that name it. */
export function entity(id: number) {
  const e = db().prepare("select id, name, type, summary, aliases from entities where id = ?").get(id) as { id: number; name: string; type: string; summary: string; aliases: string } | undefined;
  if (!e) return null;
  const pages = db().prepare("select p.id, p.title, p.url, p.space from entity_pages ep join pages p on p.id = ep.page_id where ep.entity_id = ? order by p.updated_at desc limit 30").all(id);
  return { ...e, aliases: JSON.parse(e.aliases) as string[], related: relatedOf(id, 50), pages };
}

/**
 * What's relevant to a piece of work (a todo): its words and its ticket — the pages, and the
 * entities it touches. No AI: quick enough to ask for every todo.
 */
export function related(text: string, ticket?: string | null, limit = 5): { pages: PageHit[]; entities: EntityHit[] } {
  const q = [ticket ?? "", text].join(" ");
  return { pages: searchPages(q, limit), entities: searchEntities(q, 4) };
}

export type SystemLink = { env: "prod" | "test" | "dev" | "other"; label: string; url: string; pageId: string; pageTitle: string; pageUrl: string };

const ENV_WORDS: [SystemLink["env"], RegExp][] = [
  ["prod", /\b(prod|production|produktion|produktiv|live|www)\b/i],
  ["test", /\b(test|testing|staging|stage|stg|abnahme|uat|qa|int|integration|preview|preprod|pre-prod)\b/i],
  ["dev", /\b(dev|develop|development|entwicklung|ddev|local|lokal)\b/i],
];
const envOf = (label: string, url: string): SystemLink["env"] => {
  for (const [env, re] of ENV_WORDS) if (re.test(label)) return env;
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  if (/(^|[.-])(test|staging|stage|stg|uat|qa|int|preview)([.-]|$)/i.test(host)) return "test";
  if (/(^|[.-])(dev|ddev|docker|local)([.-]|$)/i.test(host)) return "dev";
  return "other";
};

/**
 * The addresses of a piece of work's systems (test, prod …): the lines with a web address from the pages that are about it —
 * "Production | https://…", "Staging | https://…" — each with the environment its label (or host) says. No AI: the caller picks.
 */
export function systemLinks(text: string, ticket?: string | null, limit = 40): SystemLink[] {
  const q = [ticket ?? "", text].join(" ");
  const pages = new Map<string, { id: string; title: string; url: string }>();
  for (const p of [...searchPages(q, 8), ...searchPages(`${q} Production Staging Test Dev URL`, 8)]) pages.set(p.id, p);
  const out: SystemLink[] = [];
  const seen = new Set<string>();
  for (const p of pages.values()) {
    if (/^zeff:/.test(p.id)) continue;
    const body = (db().prepare("select body from pages where id = ?").get(p.id) as { body: string } | undefined)?.body ?? "";
    let n = 0;
    for (const line of body.split("\n")) {
      const m = line.match(/https?:\/\/[^\s|)<>"]+/);
      if (!m || /mailto:/.test(line)) continue;
      const url = m[0].replace(/[.,;]+$/, "");
      const label = line.slice(0, m.index).replace(/[|:()\-*•\s]+$/g, "").replace(/^[|:()\-*•\s]+/g, "").slice(0, 80);
      const env = envOf(label, url);
      // Environments only (and a few named systems with a label): documentation links and the like are no systems.
      if (label.length > 40 || (env === "other" && (!label || /^(https?:|doku|doc|official|siehe|see|head over)/i.test(label)))) continue;
      const key = `${env}|${url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ env, label, url, pageId: p.id, pageTitle: p.title, pageUrl: p.url });
      if (++n >= 14) break;
    }
  }
  const rank = { prod: 0, test: 1, dev: 2, other: 3 } as const;
  return out.sort((a, b) => rank[a.env] - rank[b.env]).slice(0, limit);
}

export type RepoSource = { id: string; title: string; space: string; url: string; summary: string | null; lines: string[] };

/**
 * What the knowledge holds about a project, as raw material for a summary: for each search term (its name, repository,
 * Jira projects …) the best pages — Zeff's own sources left out — each with its abstract and the lines that carry a web
 * address (the label stands in front of it: "Staging | https://…"). No AI: the caller decides what belongs.
 */
export function repoSources(terms: string[], limit = 14): RepoSource[] {
  const pages = new Map<string, PageHit & { hits: number }>();
  for (const term of terms) {
    for (const p of searchPages(term, 8)) {
      if (/^zeff:/.test(p.id)) continue;
      const have = pages.get(p.id);
      pages.set(p.id, { ...p, hits: (have?.hits ?? 0) + 1, score: Math.max(p.score, have?.score ?? 0) });
    }
  }
  // Found by several terms first (the name AND the project), then by score.
  const best = [...pages.values()].sort((a, b) => b.hits - a.hits || b.score - a.score).slice(0, limit);
  return best.map((p) => {
    const body = (db().prepare("select body from pages where id = ?").get(p.id) as { body: string } | undefined)?.body ?? "";
    const lines = body
      .split("\n")
      .filter((l) => /https?:\/\//.test(l) && !/mailto:/.test(l))
      .map((l) => l.replace(/\s+/g, " ").trim().slice(0, 240))
      .slice(0, 30);
    return { id: p.id, title: p.title, space: p.space, url: p.url, summary: p.summary, lines };
  });
}

export type LoginSource = { id: string; title: string; url: string; /** The page names the address itself (not only the project). */ host: boolean; lines: string[] };

/** A line that may carry a login: a user, a password, a basic-auth or .htaccess note — or an address with a login in it. */
const LOGIN_CUE = /\b(user(name)?|benutzer(name)?|nutzer|login|anmeld|passw(or)?d|passwort|kennwort|pw|pwd|pass|htaccess|htpasswd|basic[\s-]?auth|credentials?|zugang(sdaten)?|zugriff|auth)\b|:\/\/[^\s/:@]+:[^\s/@]+@/i;

/** The pages that write `text` out (an address, a part of one): found by its words as a phrase in the full-text index, then checked. */
export function pagesNaming(text: string, limit = 40): { id: string; title: string; url: string; body: string }[] {
  const t = text.toLowerCase();
  const words = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return [];
  const ids = [...new Set((db().prepare("select page_id from chunks_fts where chunks_fts match ? limit 400").all(`"${words.join(" ")}"`) as { page_id: string }[]).map((r) => r.page_id))].slice(0, limit * 2);
  if (!ids.length) return [];
  const rows = db().prepare(`select id, title, url, body from pages where id in (${ids.map(() => "?").join(",")})`).all(...ids) as { id: string; title: string; url: string; body: string }[];
  return rows.filter((r) => String(r.body ?? "").toLowerCase().includes(t)).slice(0, limit);
}

/**
 * Where the knowledge may hold the login of a system (HTTP basic auth in front of a test server, …), for one address: the pages
 * that name its host, then those the project's terms find with login words — each with only the lines around the login words
 * (and those that name the host). No AI, nothing kept: the caller (Zeff) reads the login out and tries it.
 */
export function loginSources(url: string, terms: string[], limit = 8): LoginSource[] {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return [];
  }
  if (!host) return [];
  const label = host.replace(/^www\./, "").split(".")[0];
  const found = new Map<string, { id: string; title: string; url: string; body: string; host: boolean }>();
  const add = (rows: { id: string; title: string; url: string; body: string }[], byHost: boolean) => {
    for (const r of rows) if (!/^zeff:/.test(r.id) && !found.has(r.id)) found.set(r.id, { ...r, host: byHost });
  };
  // (the address itself — written out on the page, or its first name part: "test-www-example-de"; found through the full-text index, and
  // only those pages read whole: reading every page's text for it took longer than Zeff waits)
  add(pagesNaming(host), true);
  if (label.length >= 6 && label !== host) add(pagesNaming(label), true);
  // (the project's pages about logins — one search: a project's word and a login word on the same piece of a page; one search per word,
  // each ranking every page with a login word, took seconds apiece)
  const projectWords = terms.slice(0, 8).map((x) => ftsQuery(x, 4)).filter(Boolean);
  if (projectWords.length) {
    const q = `(${projectWords.join(" OR ")}) AND (${ftsQuery("Zugang Login Passwort Zugangsdaten htaccess credentials")})`;
    const ids = [...new Set((db().prepare("select page_id from chunks_fts where chunks_fts match ? order by rank limit 80").all(q) as { page_id: string }[]).map((r) => r.page_id))]
      .filter((id) => !found.has(id))
      .slice(0, 16);
    if (ids.length) add(db().prepare(`select id, title, url, body from pages where id in (${ids.map(() => "?").join(",")})`).all(...ids) as never[], false);
  }
  const out: LoginSource[] = [];
  for (const p of found.values()) {
    const lines = p.body.split("\n");
    const keep = new Set<number>();
    lines.forEach((l, i) => {
      const cue = LOGIN_CUE.test(l);
      const names = l.toLowerCase().includes(host) || (label.length >= 6 && l.toLowerCase().includes(label));
      if (cue || names) for (let k = Math.max(0, i - (cue ? 2 : 1)); k <= Math.min(lines.length - 1, i + 3); k++) keep.add(k);
    });
    // (only a page with a login word near: a page that merely names the address has no login for it)
    if (![...keep].some((i) => LOGIN_CUE.test(lines[i]))) continue;
    const picked = [...keep].sort((a, b) => a - b).map((i) => lines[i].replace(/\s+/g, " ").trim().slice(0, 300)).filter(Boolean);
    out.push({ id: p.id, title: p.title, url: p.url, host: p.host, lines: picked.slice(0, 60) });
  }
  return out.sort((a, b) => Number(b.host) - Number(a.host)).slice(0, limit);
}

export type AccessHit = { system: string; url: string; kind: string; user: string; password: string; note: string; pageId: string; title: string; pageUrl: string };

/**
 * The accesses the compile found for an address, from the data alone (no AI, no text read): those given for its host — and those of an
 * entity (an environment, a system) whose address (attribute url) is on that host. Basic auth first. Carries passwords: only for
 * /api/logins, behind the server's token.
 */
export function accessesFor(url: string): AccessHit[] {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return [];
  }
  if (!host) return [];
  // (the entities whose address is on the host: their attribute url — read as a host the same way)
  const owners = (db().prepare("select entity_id, value from entity_attrs where key = 'url' and instr(lower(value), ?) > 0").all(host) as { entity_id: number; value: string }[])
    .filter((a) => {
      try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(a.value) ? a.value : `https://${a.value}`).hostname.toLowerCase() === host;
      } catch {
        return false;
      }
    })
    .map((a) => a.entity_id);
  const rows = db()
    .prepare(
      `select a.system, a.url, a.kind, a.user, a.secret password, a.note, a.page_id pageId, p.title, p.url pageUrl
         from accesses a join pages p on p.id = a.page_id
        where a.host = ? ${owners.length ? `or (a.host = '' and a.entity_id in (${owners.map(() => "?").join(",")}))` : ""}`,
    )
    .all(host, ...owners) as AccessHit[];
  const rank = (k: string) => (k === "basic-auth" ? 0 : k === "other" ? 1 : 2);
  if (rows.length) return rows.sort((a, b) => rank(a.kind) - rank(b.kind));
  return siblingAccesses(host).sort((a, b) => rank(a.kind) - rank(b.kind));
}

/** A host's first name part as its words ("test-www-example-de" → test, www, example, de). */
const wordsOf = (label: string) => new Set(label.split(/[-_]+/).filter(Boolean));

/**
 * The accesses of the same environment under another address: a host beside it (the same parent domain) whose first name part shares
 * most of its words — "test-red-example-de" beside "test-www-example-de" (the editors' and the visitors' address of one test system,
 * behind one login). The closest first, at most 12: each is tried against the address, only what opens it counts.
 */
function siblingAccesses(host: string): AccessHit[] {
  const [label, ...rest] = host.split(".");
  const parent = rest.join(".");
  if (!parent.includes(".")) return [];
  const mine = wordsOf(label);
  // (its name — the longest of its words: "shop" of "test-www-shop-de" — must be the other's too; www, de, test alone make no sibling)
  const name = [...mine].sort((a, b) => b.length - a.length)[0] ?? "";
  const rows = db()
    .prepare(
      `select a.system, a.url, a.kind, a.user, a.secret password, a.note, a.page_id pageId, p.title, p.url pageUrl, a.host
         from accesses a join pages p on p.id = a.page_id where a.host like ? and a.host <> ?`,
    )
    .all(`%.${parent}`, host) as (AccessHit & { host: string })[];
  return rows
    .filter((r) => r.host.split(".").slice(1).join(".") === parent)
    .map((r) => {
      const theirs = wordsOf(r.host.split(".")[0]);
      const shared = [...theirs].filter((w) => mine.has(w)).length;
      return { r, score: theirs.has(name) ? shared / Math.max(mine.size, theirs.size) : 0 };
    })
    .filter((x) => x.score > 0.5)
    .sort((x, y) => y.score - x.score)
    .slice(0, 12)
    .map(({ r: { host: _h, ...hit } }) => hit);
}
