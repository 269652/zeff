import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

setupTempData();

/**
 * ADP World (zeff-plugins/plugins/adpworld-ext): its scraper's reading of ADP's page (pure — no browser), its sync putting each new payslip
 * into the documents once (the driver stood in for), and the payslips offered to a todo's plan as documents it can provide.
 */

const skip = skipWithoutRepo("adpworld-ext");
const adp = async () => (await import(pathToFileURL(path.join(repoPlugin("adpworld-ext"), "lambdas", "adpworld.driver", "adp.mjs")).href)) as typeof import("../../zeff-plugins/plugins/adpworld-ext/lambdas/adpworld.driver/adp.mjs");

test("ADP's page read: sign-in recognised, payslips found in its JSON and its links, their month, key and name", { skip }, async () => {
  const a = await adp();
  assert.equal(a.isSignIn("https://online.emea.adp.com/signin/v1/?APPID=ADPworld"), true);
  assert.equal(a.isSignIn("https://adpworld.adp.com/ADPWorld/"), false);
  assert.equal(a.payMonth("Entgeltabrechnung Oktober 2026"), "2026-10");
  assert.equal(a.payMonth("payDate 2026-09-30"), "2026-09");
  assert.equal(a.payMonth("10/2026"), "2026-10");
  const json = a.payslipsInJson(
    [
      { url: "https://adpworld.adp.com/api/payslips", body: { items: [{ documentId: "A1", title: "Gehaltsabrechnung", period: "2026-10", downloadUrl: "/api/doc/A1.pdf" }, { documentId: "A2", title: "Gehaltsabrechnung", period: "2026-09", downloadUrl: "/api/doc/A2.pdf" }] } },
      { url: "https://adpworld.adp.com/api/news", body: [{ id: 3, title: "Kantine", url: "/news/3" }] },
    ],
    "https://adpworld.adp.com/ADPWorld/",
  );
  assert.deepEqual(json.map((x: { url: string; month: string }) => [x.url, x.month]), [["https://adpworld.adp.com/api/doc/A1.pdf", "2026-10"], ["https://adpworld.adp.com/api/doc/A2.pdf", "2026-09"]], "the payslips — not the news");
  const links = a.payslipsInLinks([{ href: "https://adpworld.adp.com/x/download?id=7", text: "Lohnabrechnung 08/2026" }, { href: "https://adpworld.adp.com/help", text: "Hilfe" }]);
  assert.deepEqual(links.map((x: { month: string }) => x.month), ["2026-08"]);
  assert.equal(a.keyOf({ id: "A1", url: "x" }), "id:A1");
  assert.equal(a.keyOf({ id: "", url: "https://h/x/download?id=7&ts=123" }), "url:/x/download?id=7", "volatile parts dropped: the same payslip, the same key");
  assert.equal(a.fileName("2026-10", "", 1), "ADP Gehaltsabrechnung 2026-10.pdf");
});

async function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-adpworld-ext-"));
  process.env.ZEFF_PLUGINS_DIR = dir;
  fs.cpSync(repoPlugin("adpworld-ext"), path.join(dir, "adpworld-ext"), { recursive: true });
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "documents", "todos"]) setInstalled(id as never, true);
  await import("@/plugins/contributions");
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled("adpworld-ext", true);
  const life = await import("@/plugins/workspace/package-life");
  const pkg = await life.offeredPackage("adpworld-ext");
  assert.ok(pkg, "its app is offered");
  await life.installTracked(pkg!, null, { allow: true });
}

test("ADP World's sync: each new payslip into the documents once (source adpworld); the payslips offered to a todo's plan", { skip }, async () => {
  await world();
  const pdf = (s: string) => Buffer.from(`%PDF-1.4\n${s}\n%%EOF`).toString("base64");
  const calls: unknown[] = [];
  (globalThis as { __zeffDriverStandIn?: unknown }).__zeffDriverStandIn = (name: string, event: { skip?: string[] }) => {
    calls.push([name, event]);
    const all = [
      { id: "id:A1", name: "ADP Gehaltsabrechnung 2026-10.pdf", mime: "application/pdf", base64: pdf("oktober") },
      { id: "id:A2", name: "ADP Gehaltsabrechnung 2026-09.pdf", mime: "application/pdf", base64: pdf("september") },
    ];
    const files = all.filter((f) => !(event.skip ?? []).includes(f.id));
    return { ok: true, files, found: 2, message: `${files.length} new` };
  };
  try {
    const { runFlow } = await import("@/plugins/workspace/flows/engine");
    const r1 = await runFlow("adpworld.sync", {});
    assert.equal(r1.status, "done", r1.error ?? "");
    assert.deepEqual(r1.output, { ok: true, message: "2 new" });
    const r2 = await runFlow("adpworld.sync", {});
    assert.equal(r2.status, "done", r2.error ?? "");
    assert.deepEqual((calls[1] as [string, { skip: string[] }])[1].skip.sort(), ["id:A1", "id:A2"], "the second sync skips what was taken");
    const { getSqlite } = await import("@/db");
    const kept = getSqlite().prepare("select d.name from document_origins o join documents d on d.id = o.doc_id where o.source = 'adpworld' order by d.name").all() as { name: string }[];
    assert.deepEqual(kept.map((x) => x.name), ["ADP Gehaltsabrechnung 2026-09.pdf", "ADP Gehaltsabrechnung 2026-10.pdf"]);

    // A todo's plan: the payslips are documents ADP World provides (fetched first).
    const gen = await import("@/plugins/documents/generators");
    const offered = gen.listGenerators().find((g) => g.id === "ext:adpworld-ext.payslips");
    assert.ok(offered, "offered to the planner");
    assert.match(offered!.describe, /Gehaltsabrechnung/);
    const docs = await gen.runGenerator("ext:adpworld-ext.payslips");
    assert.equal(docs.length, 2);
  } finally {
    delete (globalThis as { __zeffDriverStandIn?: unknown }).__zeffDriverStandIn;
  }
});
