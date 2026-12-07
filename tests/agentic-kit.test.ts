import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";

setupTempData();

/**
 * The kit made for building anything on the fly (docs/zeff-in-zeff.md, "An operating system for agents"): every permission declared
 * once; programs of this computer and containers as flow steps, each granted by its name; one way for anything built to propose
 * something and hear the answer (the review queue, hints, never twice, Later); what this Zeff can be built from, read off the
 * registries; and what of what is built stands in the way.
 */

async function world() {
  const { setInstalled } = await import("@/plugins/state");
  for (const id of ["workspace", "todos", "studio"]) setInstalled(id, true);
  await import("@/plugins/contributions");
  await import("@/plugins/workspace/kit-proposals");
  return { s: await import("@/plugins/workspace/flows/store"), e: await import("@/plugins/workspace/flows/engine") };
}

let n = 0;
const name = (base: string) => `${base}.k${++n}`;

test("permissions: each declared once — the reference, the refusals and the cleaning follow from it, what is stored stays as it was", async () => {
  const p = await import("@/plugins/workspace/flows/permissions");
  const { PERMISSION_NOTES } = await import("@/plugins/workspace/flows/reference");
  const { FLAG_NEEDS, refusal } = await import("@/plugins/workspace/flows/needs");
  const { KERNEL_CONTRACT } = await import("@/lib/kernel/contract");
  assert.deepEqual(Object.keys(PERMISSION_NOTES), p.PERMISSION_KEYS);
  assert.deepEqual([...p.PERMISSION_KEYS].sort(), [...KERNEL_CONTRACT.flowPermissions].sort());
  for (const k of FLAG_NEEDS) assert.ok(p.FLAG_PERMISSIONS.includes(k), `${k} is a flag`);
  assert.equal(refusal("proposals"), "This flow may not propose anything to you — grant it under the flow's permissions (proposals).");
  // (the order things are stored in is the registry's: the old keys first, as before)
  const clean = p.normalizePermissions({ docker: ["Python:3.12-Slim", "alpine:*", "bad image"], programs: ["git", "C:\\tools\\git.exe", "../x", "ffmpeg", "git"], proposals: true, ai: true, web: ["Example.org"] });
  assert.deepEqual(Object.keys(clean), ["web", "ai", "proposals", "programs", "docker"]);
  assert.deepEqual(clean.programs, ["ffmpeg", "git"]);
  assert.deepEqual(clean.docker, ["alpine:*", "python:3.12-slim"]);
  // (a source is any name: which ones there are is the plugins' — the kernel lists none)
  // (a sync keeps only the sources Zeff knows — as before)
  assert.deepEqual(p.normalizePermissions({ sync: ["gmail", "my-source", "Bad Name", "gmail"] }).sync, ["gmail"]);
  assert.equal(p.normalizePermissions({ sync: ["my-source"] }).sync, undefined);
  assert.equal(p.nameGranted(["python:*"], "python:3.12"), true);
  assert.equal(p.nameGranted(["python:3.11"], "python:3.12"), false);
});

test("cli.run: only a program granted by its name, only in the flow's folders, no shell, never in a dry run", async () => {
  const { s, e } = await world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-cli-test-"));
  fs.writeFileSync(path.join(dir, "in.txt"), "hello from a file");
  const flow = (permissions: Record<string, unknown>, input: Record<string, unknown>) =>
    s.createFlow({ name: name("cli"), permissions, nodes: [{ id: "c", kind: "action", action: "cli.run", input }], output: "{{ steps.c }}" });
  const node = path.basename(process.execPath, path.extname(process.execPath));

  const refused = await e.runFlow(flow({}, { program: node, args: ["-e", "console.log(1)"] }), {});
  assert.equal(refused.status, "failed");
  assert.match(String(refused.error), /may not start .* \(programs\)/);

  const outside = await e.runFlow(flow({ programs: [node] }, { program: node, args: ["-e", "1"], cwd: dir }), {});
  assert.equal(outside.status, "failed");
  assert.match(String(outside.error), /may not reach/);

  const dry = await e.runFlow(flow({ programs: [node] }, { program: node, args: ["-e", "require('fs').writeFileSync('x','1')"] }), {}, { dry: true });
  assert.equal(dry.status, "done");
  assert.equal((dry.output as { dryRun?: boolean }).dryRun, true, "nothing was started");

  // (an argument is never read as a command: a ; or a && is just text for the program)
  const ok = await e.runFlow(
    flow({ programs: [node], fs: [{ root: dir }] }, { program: node, args: ["-e", "process.stdout.write(require('fs').readFileSync('in.txt','utf8') + ' & ' + process.argv[1] + ' ' + (process.env.ZEFF_SECRET_TEST || 'no secret'))", "a;b && c"], cwd: dir }),
    {},
  );
  assert.equal(ok.status, "done", String(ok.error));
  const out = ok.output as { ok: boolean; code: number; stdout: string };
  assert.deepEqual([out.ok, out.code], [true, 0]);
  assert.equal(out.stdout, "hello from a file & a;b && c no secret");

  // (a program that isn't there says so)
  const missing = await e.runFlow(flow({ programs: ["no-such-program-zeff"] }, { program: "no-such-program-zeff" }), {});
  assert.match(String(missing.error), /not on this computer/);

  // (past its time it is ended)
  const slow = await e.runFlow(flow({ programs: [node] }, { program: node, args: ["-e", "setTimeout(()=>{}, 20000)"], timeoutSeconds: 1 }), {});
  assert.equal(slow.status, "done");
  assert.equal((slow.output as { timedOut: boolean }).timedOut, true);
});

test("docker.run: only a granted image, mounts only of the flow's folders, no network unless any address may be reached", async () => {
  const { s, e } = await world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zeff-docker-test-"));
  const flow = (permissions: Record<string, unknown>, input: Record<string, unknown>) =>
    s.createFlow({ name: name("dock"), permissions, nodes: [{ id: "d", kind: "action", action: "docker.run", input }], output: "{{ steps.d }}" });
  const no = await e.runFlow(flow({}, { image: "alpine:3", command: ["echo", "hi"] }), {});
  assert.match(String(no.error), /may not run the image “alpine:3”/);
  const net = await e.runFlow(flow({ docker: ["alpine:*"] }, { image: "alpine:3", network: true }), {});
  assert.match(String(net.error), /any address \(\*\)/);
  const mount = await e.runFlow(flow({ docker: ["alpine:*"] }, { image: "alpine:3", mounts: [{ folder: dir, at: "/data" }] }), {});
  assert.match(String(mount.error), /may not reach/);
  const write = await e.runFlow(flow({ docker: ["alpine:*"], fs: [{ root: dir }] }, { image: "alpine:3", mounts: [{ folder: dir, at: "/data", write: true }] }), {});
  assert.match(String(write.error), /may read but not write/);
  const at = await e.runFlow(flow({ docker: ["alpine:*"], fs: [{ root: dir }] }, { image: "alpine:3", mounts: [{ folder: dir, at: "../etc" }] }), {});
  assert.match(String(at.error), /no place in a container/);
  const dry = await e.runFlow(flow({ docker: ["alpine:*"], fs: [{ root: dir }] }, { image: "alpine:3", command: ["ls", "/data"], mounts: [{ folder: dir, at: "/data" }] }), {}, { dry: true });
  assert.equal(dry.status, "done", String(dry.error));
  assert.deepEqual((dry.output as { dryRun: boolean; would: string }).would, "Run a container");
});

test("proposals: a flow proposes, the review queue shows it with a hint on its page — accepted, its own app's flow runs; dismissed, never again", async () => {
  const { s, e } = await world();
  const { reviewItems, reviewAct } = await import("@/lib/review");
  const { hintsFor } = await import("@/lib/hints");
  const accept = s.createFlow({ name: name("adopt"), permissions: {}, nodes: [{ id: "r", kind: "return", value: { message: "Adopted {{ input.proposal.key }} with {{ input.proposal.data.n }}" } }] });
  const propose = (key: string, extra: Record<string, unknown> = {}) =>
    s.createFlow({
      name: name("detect"),
      permissions: { proposals: true },
      nodes: [{ id: "p", kind: "action", action: "proposal.put", input: { key, title: `Tidy ${key}`, why: "It was opened 0 times in 30 days.", page: "/todos", accept: accept.name, data: { n: 7 }, label: "Tidy-ups", ...extra } }],
      output: "{{ steps.p }}",
    });

  const denied = await e.runFlow(s.createFlow({ name: name("noperm"), permissions: {}, nodes: [{ id: "p", kind: "action", action: "proposal.put", input: { key: "x", title: "X" } }] }), {});
  assert.match(String(denied.error), /may not propose anything to you/);

  const first = await e.runFlow(propose("tidy-a"), {});
  assert.equal(first.status, "done", String(first.error));
  const put = first.output as { id: number; created: boolean; source: string };
  assert.equal(put.created, true);
  assert.equal(put.source, "kit.mine.proposals");
  assert.equal(hintsFor("/todos").some((h) => h.key === `proposal.${put.id}` && h.text === "Tidy tidy-a"), true);

  const queue = await reviewItems();
  const item = queue.items.find((i) => i.key === `kit.mine.proposals:${put.id}`);
  assert.ok(item, "in the review queue");
  assert.equal(item.kind, "Tidy-ups");
  assert.deepEqual(item.actions.map((a) => a.id), ["yes", "no", "later"]);

  // (put again: the same one, not a second)
  const again = (await e.runFlow(propose("tidy-a"), {})).output as { id: number; created: boolean };
  assert.deepEqual([again.id, again.created], [put.id, false]);

  // (Later: out of the queue, still open)
  await reviewAct(`kit.mine.proposals:${put.id}`, "later");
  assert.equal((await reviewItems()).items.some((i) => i.key === `kit.mine.proposals:${put.id}`), false);
  const { getProposal } = await import("@/lib/proposals");
  assert.equal(getProposal(put.id)?.status, "open");
  (await import("@/lib/proposals")).proposalsDb().prepare("update proposals set snooze_until = null where id = ?").run(put.id);

  // (accepted: the accepting flow of the same app runs with the proposal; the hint is over)
  const said = await reviewAct(`kit.mine.proposals:${put.id}`, "yes");
  assert.equal(said.message, "Adopted tidy-a with 7");
  assert.equal(getProposal(put.id)?.status, "accepted");
  assert.equal(hintsFor("/todos").some((h) => h.key === `proposal.${put.id}`), false);

  // (dismissed: proposed again, it stays dismissed)
  const b = (await e.runFlow(propose("tidy-b"), {})).output as { id: number };
  await reviewAct(`kit.mine.proposals:${b.id}`, "no");
  const b2 = (await e.runFlow(propose("tidy-b"), {})).output as { id: number; status: string; created: boolean };
  assert.deepEqual([b2.id, b2.status, b2.created], [b.id, "dismissed", false]);

  // (an accepting flow must be one that is there)
  const wrong = await e.runFlow(propose("tidy-c", { accept: "no.such.flow" }), {});
  assert.match(String(wrong.error), /no flow “no.such.flow”/);
});

test("proposal.sync: a detector's current set — what it no longer names expires; proposal.list reads its own app's", async () => {
  const { s, e } = await world();
  const sync = (keys: string[]) =>
    s.createFlow({
      name: name("sync"),
      permissions: { proposals: true },
      nodes: [{ id: "s", kind: "action", action: "proposal.sync", input: { source: "health", label: "Repairs", items: keys.map((k) => ({ key: k, title: `Repair ${k}` })) } }],
      output: "{{ steps.s }}",
    });
  const one = await e.runFlow(sync(["a", "b", "c"]), {});
  assert.deepEqual(one.output, { put: 3, created: 3, expired: 0 });
  const two = await e.runFlow(sync(["b", "c", "d"]), {});
  assert.deepEqual(two.output, { put: 3, created: 1, expired: 1 });
  const list = s.createFlow({ name: name("list"), permissions: {}, nodes: [{ id: "l", kind: "action", action: "proposal.list", input: { source: "health", status: "all" } }], output: "{{ steps.l }}" });
  const got = (await e.runFlow(list, {})).output as { key: string; status: string }[];
  assert.deepEqual(got.map((p) => `${p.key}:${p.status}`).sort(), ["a:expired", "b:open", "c:open", "d:open"]);
});

test("kit.catalog: what this Zeff can be built from, read off the registries — and as a brief for a prompt", async () => {
  const { s, e } = await world();
  const f = s.createFlow({ name: name("cat"), permissions: {}, nodes: [{ id: "c", kind: "action", action: "kit.catalog", input: { parts: ["actions", "permissions", "steps", "tags", "machine"] } }], output: "{{ steps.c }}" });
  const r = await e.runFlow(f, {});
  assert.equal(r.status, "done", String(r.error));
  const c = r.output as { actions: { name: string; needs: string[] }[]; permissions: { key: string }[]; steps: string[]; tags: string[]; machine: { docker: { up: boolean } }; counts: Record<string, number>; text: string };
  for (const a of ["cli.run", "docker.run", "proposal.put", "proposal.sync", "kit.catalog", "kit.health", "hint.put", "db.insert"]) assert.ok(c.actions.some((x) => x.name === a), a);
  assert.deepEqual(c.actions.find((a) => a.name === "cli.run")?.needs, ["programs", "fs"]);
  assert.ok(c.permissions.some((p) => p.key === "docker"));
  assert.ok(c.steps.includes("foreach") && c.tags.includes("button"));
  assert.equal(c.counts.actions, c.actions.length);
  assert.match(c.text, /ACTIONS a flow step can call/);
  assert.match(c.text, /- machine: cli\.run, docker\.run, machine\.status/);
  assert.match(c.text, /THIS COMPUTER/);
  assert.equal("functions" in c, false, "only the parts asked for");
});

test("kit.health: flows that fail, flows that wait for permissions — each a finding with a stable key, ready for proposal.sync", async () => {
  const { s, e } = await world();
  const failing = s.createFlow({ name: name("breaks"), permissions: {}, nodes: [{ id: "x", kind: "fail", message: "Nope." }] });
  for (let i = 0; i < 3; i++) await e.runFlow(failing, {});
  const waiting = s.createFlow({ name: name("waits"), permissions: {}, requested: { ai: true }, nodes: [{ id: "r", kind: "return", value: 1 }] });
  const { kitHealth } = await import("@/plugins/workspace/kit-health");
  const { findings } = await kitHealth();
  const fails = findings.find((x) => x.key === `health.flow-fails.${failing.name}`);
  assert.ok(fails, "the failing flow");
  assert.match(fails.why, /^3 of 3 runs/);
  assert.equal(fails.error, "Nope.");
  assert.equal(fails.href, `/studio?flow=${failing.pageId}`);
  const waits = findings.find((x) => x.key === `health.flow-waits.${waiting.name}`);
  assert.ok(waits, "the flow that waits");
  assert.match(waits.why, /asks for ai/);
});
