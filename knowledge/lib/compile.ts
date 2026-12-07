import { ai, backendFor } from "./llm";
import { db, endRun, startRun } from "./db";

/**
 * Compiling: the AI (Copilot or Claude, a plugin) reads the new and changed pages (a few at a time) and says what each is
 * about — a summary, its concepts in other words (German and English, synonyms: the search finds
 * them by meaning, not only by its words), the entities in it (systems, components, people,
 * teams, customers, processes, terms, tickets) and how they relate, each fact with its page.
 * Entities of the same name from different pages are one: that's the graph.
 */

export const ENTITY_TYPES = ["system", "component", "service", "project", "person", "team", "customer", "process", "term", "ticket", "document", "environment"] as const;

/** What an access is to (the basic auth in front of a site, a CMS's or an app's login, a server's, a database's …). */
export const ACCESS_KINDS = ["basic-auth", "cms", "app", "ssh", "ftp", "database", "vpn", "api", "other"] as const;

/** What a compile extracts: a page compiled with an older one is compiled again (the pages got new fields — attributes, accesses). */
export const COMPILE_VERSION = 2;

/** What the pages may say about the owner, as figures (profile.ts). */
export const PROFILE_KEYS = ["net_income", "rent"] as const;

type Extracted = {
  pages: {
    id: string;
    summary: string;
    concepts: string[];
    entities: { name: string; type: string; aliases?: string[]; summary?: string; /** What the page says about it as data. */ attributes?: { key: string; value: string }[] }[];
    /** The access data on the page (logins, basic auth, accounts). */
    accesses?: { system?: string; url?: string; kind?: string; user?: string; password?: string; note?: string }[];
    relations: { from: string; rel: string; to: string; fact?: string }[];
    /** What the page says about the owner, as figures (profile.ts). */
    profile?: { key: string; period: string; amount: number; text?: string }[];
  }[];
};

const SCHEMA = {
  type: "object",
  required: ["pages"],
  properties: {
    pages: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "summary", "concepts", "entities", "relations"],
        properties: {
          id: { type: "string" },
          summary: { type: "string" },
          concepts: { type: "array", items: { type: "string" } },
          entities: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "type"],
              properties: {
                name: { type: "string" },
                type: { type: "string", enum: [...ENTITY_TYPES] },
                aliases: { type: "array", items: { type: "string" } },
                summary: { type: "string" },
                attributes: { type: "array", items: { type: "object", required: ["key", "value"], properties: { key: { type: "string" }, value: { type: "string" } } } },
              },
            },
          },
          accesses: {
            type: "array",
            items: { type: "object", required: ["system", "url", "kind", "user", "password"], properties: { system: { type: "string" }, url: { type: "string" }, kind: { type: "string", enum: [...ACCESS_KINDS] }, user: { type: "string" }, password: { type: "string" }, note: { type: "string" } } },
          },
          relations: {
            type: "array",
            items: { type: "object", required: ["from", "rel", "to"], properties: { from: { type: "string" }, rel: { type: "string" }, to: { type: "string" }, fact: { type: "string" } } },
          },
          profile: {
            type: "array",
            items: { type: "object", required: ["key", "period", "amount"], properties: { key: { type: "string", enum: [...PROFILE_KEYS] }, period: { type: "string", description: "YYYY-MM" }, amount: { type: "number" }, text: { type: "string" } } },
          },
        },
      },
    },
  },
};

const INSTRUCTIONS = `Du baust die Wissensbasis eines Menschen aus seinen Seiten: Confluence-Seiten eines Projekts — und genauso seine persönlichen Notizen, Chats (WhatsApp, Teams), Mails, Todos und Buchungen. Verarbeite JEDE Seite, auch private, persönliche oder belastende (sachlich und respektvoll — es ist seine eigene Wissensbasis, nur er sieht sie). Bei persönlichen Seiten zählt, was man sich merken will: Personen und wie sie zu ihm stehen, Daten (Geburtstage, Termine, Fristen), Orte, Absprachen, Zusagen, Vorlieben. Lies jede Seite und gib je Seite (id wie angegeben) zurück:
- summary: 2–4 Sätze, worum es geht und was man daraus wissen muss (Sprache der Seite).
- concepts: 10–25 Begriffe, unter denen man die Seite suchen würde — Synonyme, Oberbegriffe, deutsche UND englische Wörter, Abkürzungen ausgeschrieben, Fachbegriffe (z. B. "Bestelllink", "order link", "Publikation", "publication", "TYPO3", "Fluid-Template").
- entities: die wichtigen Dinge der Seite — Systeme, Komponenten, Services, Projekte, Personen, Teams, Kunden, Prozesse, Fachbegriffe, Tickets (z. B. PROJ-123), Dokumente, Umgebungen (Test, Live …). Name so, wie er üblich heißt; aliases für andere Schreibweisen; summary ein Satz, was es ist.
  attributes: was die Seite über die Entität als DATEN sagt, je ein key/value — Schlüssel kurz, klein, englisch, immer gleich benannt: url (eine Adresse, vollständig mit https://), env (prod | stage | test | dev), cms, backend, frontend, technology, version, hosting, repository, owner, contact, email, phone, team, customer, project, ticket, start, end, date, location, role … (ein Schlüssel kann mehrmals vorkommen: zwei Adressen, zwei Werte). Werte wörtlich von der Seite, kurz. Eine Umgebung (Test, Stage, Live eines Systems) ist eine eigene Entität vom Typ environment mit ihrer url und env.
- accesses: JEDE Zugangsangabe der Seite (Login, Benutzer/Passwort, .htaccess/HTTP-Basic-Auth vor einer Seite, CMS-Backend-Konto, SSH, FTP, Datenbank, VPN, API-Key) — system: wofür (Name der Entität, z. B. die Umgebung), url: die Adresse, für die er gilt (vollständig, so wie auf der Seite; keine: ""), kind: basic-auth (Schutz vor einer Website/einem Testsystem), cms, app, ssh, ftp, database, vpn, api, other; user und password WÖRTLICH, Zeichen für Zeichen (auch Sonderzeichen, nichts kürzen oder maskieren; kein Passwort: ""); note: kurz, was sonst dazu gesagt wird. Keine: eine leere Liste. Zugangsdaten gehören NUR hierher — nie in summary, concepts, attributes oder relations.
- relations: wie die Entitäten zusammenhängen (from/to: Namen aus entities; rel kurz, z. B. "nutzt", "gehört zu", "verantwortet", "läuft auf", "ersetzt", "dokumentiert"); fact: der Satz der Seite, der es belegt.
- profile: nur bei Seiten über MEINE Finanzen (Kontoauszug eines Monats, Gehaltsabrechnung, Leistungsbescheid) — Kennzahlen über mich je Monat (period "YYYY-MM", amount in Euro, text: woraus, kurz):
  - net_income: was in dem Monat an Einkommen kam — Lohn/Gehalt, Sozialleistungen (Kindergeld, Arbeitslosengeld, Wohngeld, Rente), regelmäßige Einkünfte (Honorar, Miete, Unterhalt). NICHT: Umbuchungen zwischen meinen eigenen Konten, Unterkonten, Spartöpfen, Pockets oder Aufladungen; Erstattungen und Rückbuchungen; Geld von Familie oder Freunden. Bei einem Monat, der noch läuft: keins.
  - rent: die Miete, die ich in dem Monat gezahlt habe.
  Sonst eine leere Liste.
Nur, was auf der Seite steht — nichts erfinden. Willst oder kannst du eine Seite nicht auswerten, gib für sie summary "" und leere Listen zurück — antworte aber IMMER mit gültigem JSON, nur JSON, nach diesem Schema:
${JSON.stringify(SCHEMA)}`;

const PAGE_TEXT = 5000;
const BATCH_TEXT = 20000;
const PARALLEL = 3;

/** An entity's key: its name in lower case, without accents and punctuation — one entity per key. */
export const keyOf = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

type PageRow = { id: string; title: string; space: string; body: string; version: number };

/** An address's host, in lower case ("" without one) — what an access is found by. "test.example.org/x" counts as an address too. */
export function hostOf(url: string): string {
  const u = url.trim();
  if (!u) return "";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** An entity in the search: its name, aliases, summary — and what is known of it as data (its attributes, never an access). */
export function indexEntity(id: number): void {
  const d = db();
  d.prepare("delete from entities_fts where entity_id = ?").run(id);
  const ent = d.prepare("select name, aliases, summary from entities where id = ?").get(id) as { name: string; aliases: string; summary: string } | undefined;
  if (!ent) return;
  const attrs = (d.prepare("select distinct key, value from entity_attrs where entity_id = ? order by key").all(id) as { key: string; value: string }[]).map((a) => `${a.key}: ${a.value}`).join("; ");
  let aliases: string[] = [];
  try {
    aliases = JSON.parse(ent.aliases) as string[];
  } catch {
    aliases = [];
  }
  d.prepare("insert into entities_fts (name, aliases, summary, entity_id) values (?, ?, ?, ?)").run(ent.name, aliases.join(", "), [ent.summary, attrs].filter(Boolean).join(" · "), id);
}

function batches(list: PageRow[]): PageRow[][] {
  const out: PageRow[][] = [];
  let cur: PageRow[] = [];
  let size = 0;
  for (const p of list) {
    const n = Math.min(p.body.length, PAGE_TEXT) + p.title.length + 50;
    if (cur.length && size + n > BATCH_TEXT) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(p);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

function promptOf(list: PageRow[]): string {
  const pages = list.map((p) => `=== Seite id=${p.id} · Bereich ${p.space} · „${p.title}“\n${p.body.slice(0, PAGE_TEXT)}${p.body.length > PAGE_TEXT ? "\n[…gekürzt]" : ""}`).join("\n\n");
  return `${INSTRUCTIONS}\n\n${pages}`;
}

/** What Copilot made of a page, stored: its summary and concepts, its entities and relations, what it says about you (those before replaced). */
export function savePage(page: PageRow, x: Extracted["pages"][number]): void {
  const d = db();
  const now = new Date().toISOString();
  d.transaction(() => {
    d.prepare("delete from relations where page_id = ?").run(page.id);
    d.prepare("delete from profile_facts where page_id = ?").run(page.id);
    const fact = d.prepare("insert or replace into profile_facts (key, period, amount, text, page_id, at) values (?, ?, ?, ?, ?, ?)");
    for (const f of x.profile ?? []) {
      const amount = Number(f.amount);
      if ((PROFILE_KEYS as readonly string[]).includes(f.key) && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(f.period)) && Number.isFinite(amount) && amount > 0 && amount < 1e7) fact.run(f.key, f.period, Math.round(amount * 100) / 100, String(f.text ?? "").slice(0, 300), page.id, now);
    }
    d.prepare("delete from entity_pages where page_id = ?").run(page.id);
    d.prepare("delete from entity_attrs where page_id = ?").run(page.id);
    d.prepare("delete from accesses where page_id = ?").run(page.id);
    const concepts = [...new Set((x.concepts ?? []).map((c) => c.trim()).filter(Boolean))].slice(0, 40).join(", ");
    d.prepare("update pages set summary = ?, concepts = ?, compiled_version = ?, compiled_at = ? where id = ?").run(x.summary ?? "", concepts, page.version, now, page.id);
    d.prepare("update chunks_fts set concepts = ? where page_id = ?").run(concepts, page.id);
    const ids = new Map<string, number>();
    const upsert = d.prepare(
      `insert into entities (key, name, type, aliases, summary, updated_at) values (?, ?, ?, ?, ?, ?)
       on conflict(key) do update set updated_at = excluded.updated_at,
         summary = case when length(excluded.summary) > length(entities.summary) then excluded.summary else entities.summary end
       returning id, aliases`,
    );
    // A name normalizing merged into another entity ("Max" → "Max Mustermann"): that one, the name kept as an alias.
    const merged = d.prepare("select e.key from entity_keys k join entities e on e.id = k.entity_id where k.key = ?");
    for (const e of x.entities ?? []) {
      const own = keyOf(e.name ?? "");
      if (!own || own.length > 80) continue;
      const into = merged.get(own) as { key: string } | undefined;
      const key = into?.key ?? own;
      const type = (ENTITY_TYPES as readonly string[]).includes(e.type) ? e.type : "term";
      const row = upsert.get(key, e.name.trim(), type, JSON.stringify(e.aliases ?? []), e.summary ?? "", now) as { id: number; aliases: string };
      // Aliases: those it had and the new ones.
      let had: string[] = [];
      try {
        had = JSON.parse(row.aliases) as string[];
      } catch {
        had = [];
      }
      const aliases = [...new Set([...had, ...(e.aliases ?? []), ...(into ? [e.name] : [])].map((a) => a.trim()).filter((a) => a && keyOf(a) !== key))].slice(0, 30);
      d.prepare("update entities set aliases = ? where id = ?").run(JSON.stringify(aliases), row.id);
      d.prepare("insert or ignore into entity_pages (entity_id, page_id) values (?, ?)").run(row.id, page.id);
      const attr = d.prepare("insert or ignore into entity_attrs (entity_id, key, value, page_id) values (?, ?, ?, ?)");
      for (const a of e.attributes ?? []) {
        const k = String(a.key ?? "").toLowerCase().trim().replace(/[^a-z0-9_]+/g, "_").slice(0, 40);
        const v = String(a.value ?? "").trim().slice(0, 500);
        // (a password never as an attribute — the AI was told so; a key that says it is one is left out all the same)
        if (k && v && !/pass|secret|token|kennwort|pwd/.test(k)) attr.run(row.id, k, v, page.id);
      }
      ids.set(key, row.id);
      ids.set(own, row.id);
      for (const a of aliases) ids.set(keyOf(a), row.id);
      indexEntity(row.id);
    }
    const acc = d.prepare("insert into accesses (page_id, entity_id, system, url, host, kind, user, secret, note) values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const a of x.accesses ?? []) {
      const user = String(a.user ?? "").trim().slice(0, 200);
      const secret = String(a.password ?? "").slice(0, 500);
      if (!user && !secret) continue;
      const url = String(a.url ?? "").trim().slice(0, 500);
      const system = String(a.system ?? "").trim().slice(0, 200);
      const kind = (ACCESS_KINDS as readonly string[]).includes(String(a.kind)) ? String(a.kind) : "other";
      acc.run(page.id, ids.get(keyOf(system)) ?? null, system, url, hostOf(url), kind, user, secret, String(a.note ?? "").trim().slice(0, 300));
    }
    const rel = d.prepare("insert or ignore into relations (src, dst, rel, fact, page_id) values (?, ?, ?, ?, ?)");
    for (const r of x.relations ?? []) {
      const a = ids.get(keyOf(r.from ?? ""));
      const b = ids.get(keyOf(r.to ?? ""));
      if (a && b && a !== b && r.rel?.trim()) rel.run(a, b, r.rel.trim().slice(0, 60), (r.fact ?? "").slice(0, 500), page.id);
    }
  })();
}

const state = globalThis as unknown as { __knowledgeCompile?: Promise<CompileResult> | null; __knowledgeCompileStop?: boolean; __knowledgeCompileWith?: { backend: string; model: string } | null };
export type CompileResult = { ok: boolean; message: string; pages: number; batches: number; failed: number };
export const compileRunning = () => !!state.__knowledgeCompile;
/** With which CLI and model the compile running now runs (null: none runs). */
export const compilingWith = () => (state.__knowledgeCompile ? (state.__knowledgeCompileWith ?? null) : null);
/** Stop the compile: no further calls — those under way still finish (and are kept). */
export function stopCompile(): boolean {
  if (!state.__knowledgeCompile) return false;
  state.__knowledgeCompileStop = true;
  return true;
}
export const compileStopping = () => !!state.__knowledgeCompile && !!state.__knowledgeCompileStop;

/** Compile the pages not compiled in their current version — at most `maxBatches` Copilot calls this time. */
export function compilePages(maxBatches = 250): Promise<CompileResult> {
  if (state.__knowledgeCompile) return state.__knowledgeCompile;
  const run = (async (): Promise<CompileResult> => {
    // (compiled with an older compile: once again, all of them — they get what this one extracts more)
    const was = (db().prepare("select value from settings where key = 'compileVersion'").get() as { value: string } | undefined)?.value;
    if (Number(was) !== COMPILE_VERSION) {
      markForRecompile();
      db().prepare("insert into settings (key, value) values ('compileVersion', ?) on conflict(key) do update set value = excluded.value").run(String(COMPILE_VERSION));
    }
    const runId = startRun("compile");
    const todo = db().prepare("select id, title, space, body, version from pages where compiled_version is null or compiled_version <> version order by updated_at desc").all() as PageRow[];
    const all = batches(todo);
    const work = all.slice(0, maxBatches);
    let pages = 0;
    let failed = 0;
    state.__knowledgeCompileStop = false;
    state.__knowledgeCompileWith = backendFor("compile");
    let skipped = 0;
    const skip = (p: PageRow, why: string) => {
      skipped++;
      console.warn(`[knowledge compile] ${p.title}: ohne Auswertung übernommen (${why})`);
      savePage(p, { id: p.id, summary: "", concepts: [], entities: [], relations: [] });
    };
    const one = async (list: PageRow[]): Promise<void> => {
      if (state.__knowledgeCompileStop) return;
      try {
        const r = await ai<Extracted>("compile", promptOf(list), SCHEMA, { timeoutMs: 300000 });
        const byId = new Map((r.output?.pages ?? []).map((p) => [String(p.id), p]));
        const missing: PageRow[] = [];
        for (const p of list) {
          const x = byId.get(p.id);
          if (x) {
            savePage(p, x);
            pages++;
          } else missing.push(p);
        }
        // Pages the answer left out (the AI skips some it won't take): asked again in smaller
        // batches — a single one left out is kept as compiled, empty, not tried again each run.
        if (missing.length && list.length > 1) {
          const half = Math.ceil(missing.length / 2);
          await one(missing.slice(0, half));
          if (missing.length > half) await one(missing.slice(half));
        } else if (missing.length) skip(missing[0], "nicht in der Antwort");
      } catch (e) {
        // Too much at once (or broken JSON): halves, once.
        if (list.length > 1) {
          const half = Math.ceil(list.length / 2);
          await one(list.slice(0, half));
          await one(list.slice(half));
        } else {
          const why = e instanceof Error ? e.message : String(e);
          // A page the AI won't take (no JSON for it — e.g. too personal for it): kept as compiled,
          // empty — searchable by its text, not tried again until it changes. Other errors: next run.
          if (list[0] && /without valid JSON|no JSON/i.test(why)) skip(list[0], "keine JSON-Antwort");
          else {
            failed++;
            console.warn(`[knowledge compile] ${list[0]?.title}: ${why}`);
          }
        }
      }
    };
    // Always PARALLEL calls under way — a slow one holds up only itself, not the others.
    let calls = 0;
    let next = 0;
    const worker = async () => {
      while (next < work.length && !state.__knowledgeCompileStop) {
        const list = work[next++];
        calls++;
        await one(list);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, work.length) }, worker));
    const stopped = !!state.__knowledgeCompileStop;
    const w = state.__knowledgeCompileWith;
    // Entities no page names any more: gone.
    db().exec("delete from entities_fts where entity_id not in (select entity_id from entity_pages); delete from entities where id not in (select entity_id from entity_pages);");
    const left = todo.length - pages - skipped;
    const message = `${stopped ? "Stopped: " : ""}${pages} pages compiled in ${calls} calls (${w?.backend === "claude" ? "Claude CLI" : "Copilot CLI"}${w?.model ? ` · ${w.model}` : ""})${skipped ? `, ${skipped} not taken by the AI (full text only)` : ""}${failed ? `, ${failed} failed` : ""}${left > 0 ? `, ${left} still to do` : ""}.`;
    endRun(runId, failed === 0 || pages > 0, message);
    return { ok: failed === 0 || pages > 0, message, pages, batches: work.length, failed };
  })().finally(() => {
    state.__knowledgeCompile = null;
    state.__knowledgeCompileStop = false;
    state.__knowledgeCompileWith = null;
  });
  state.__knowledgeCompile = run;
  return run;
}

/**
 * Compile again: the pages (all, or these) marked as not compiled — the next compile takes them.
 * What normalizing merged stays merged (entity_keys). The pages marked.
 */
export function markForRecompile(ids?: string[]): number {
  const d = db();
  if (!ids) return d.prepare("update pages set compiled_version = null").run().changes;
  const one = d.prepare("update pages set compiled_version = null where id = ?");
  return d.transaction(() => ids.reduce((n, id) => n + one.run(id).changes, 0))();
}

/** How many AI calls compiling every page takes (one run makes at most 250; the rest the next). */
export function recompileCalls(): number {
  return batches(db().prepare("select id, title, space, body, version from pages").all() as PageRow[]).length;
}

/** Compile what's new soon: now, or right after the run that's going (it chose its pages already). */
export function compileSoon(): void {
  if (compileRunning()) void compilePages().then(() => void compilePages());
  else void compilePages();
}

/** One page compiled now (by its id), on its own — not waiting for the run over all of them. Whether the AI gave something for it. */
export async function compileOne(id: string): Promise<boolean> {
  const p = db().prepare("select id, title, space, body, version from pages where id = ?").get(id) as PageRow | undefined;
  if (!p) throw new Error(`No page ${id}.`);
  const r = await ai<Extracted>("compile", promptOf([p]), SCHEMA, { timeoutMs: 300000 });
  const x = (r.output?.pages ?? []).find((y) => String(y.id) === p.id) ?? r.output?.pages?.[0];
  if (!x) return false;
  savePage(p, { ...x, id: p.id });
  return true;
}
