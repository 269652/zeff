import { getProblem, setProblemStatus, type Problem, type ProblemFix, type ProblemKind } from "@/lib/problems";

/**
 * The one way a problem is repaired: 🩹 on it (anywhere it shows, and on the Problems page) hands it to the Workspace assistant with
 * all it needs — which part, the error, its stack and log, the tools to read, try and save that kind of part — and the assistant
 * changes the smallest thing that repairs it, in what was built in Zeff (views, flows, functions, blocks); a prompt or a board's agents
 * it only proposes (a person applies it under Review). What it changed is one undo entry: the change card shows it and takes it back. When only Zeff's own code can repair it,
 * the assistant says so for the developer (workspace_problem_for_developer) instead of patching around it. The words it is given are a
 * System → Prompts page ("problem-fix"), so how Zeff repairs itself is changed like any prompt. Server only.
 */

export const FIX_INSTRUCTIONS = `Something in Zeff went wrong. Repair it.

{{problem}}

How to look into it:
{{look}}

Rules:
- Strict TDD, red first, then green — always:
  1. Reproduce before you change anything: read the situation it failed in (workspace_problem_situation: what the part was given, what its calls got, the environment) and save a test that fails NOW the way the problem does (workspace_repro_test — from_situation: true takes the recorded run; it is saved only when it is red).
  2. Repair the part — the smallest change.
  3. Run its tests (workspace_run_tests): the new one and every earlier one must be green. Red: your change didn't repair it — look again, don't weaken the test.
  When the part can't be tested this way (a view, a widget, a plugin's tool or driver): reproduce it as closely as its kind allows (a view's template is checked against its database; read the tool's arguments and answers in the situation) and say how you checked it.
- Change the smallest thing that repairs it, in what was built in Zeff: a view's template, a flow, a function (lambda), a block, a widget, a package's part. Keep what it does and how it looks; repair, don't rebuild.
- When the cause is how an AI step or a jobs board's agents are told to work — a prompt (workspace_prompts; the agents' rules are in the group “Agents board”) or a board's agent settings (workspace_board_agents) — propose the change with workspace_propose_change (with the problem's number); a person applies it.
- Inspect previous versions for a working example. Save the repaired kit part; only the person restores versions.
- Don't delete anyone's data. Don't widen what a flow or function may do — a flow's new permission is only asked for, the user grants it.
- What you write into a function stays switched off until the user switches it on — say so.
- When only a change to Zeff's own code (its TypeScript, not what was built in it) can repair it: don't write a mod and don't patch around it — call workspace_problem_for_developer with the problem's number, what you found, where, and the change you suggest — with the failing unit test that reproduces it from the recorded situation and environment (node:test, red before the fix, green after: the developer works test first too). Then stop.
- When the cause is outside Zeff (a sign-in ran out, a server is down, a password changed): change nothing, and say what the person has to do.
- End with two or three sentences for the person who pressed the button: what was wrong, the test that showed it (red), what you changed, and that the tests are green now.`;

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What the assistant is told to read, try and save — by the kind of part that failed. */
export function lookFor(p: Pick<Problem, "id" | "kind" | "ref" | "detail">): string {
  const [head, ...rest] = p.ref.split(":");
  const tail = rest.join(":");
  const looks: Record<ProblemKind, string> = {
    flow: `It is the flow “${tail || p.ref}” (page ${head}). workspace_read_flow reads it; workspace_flow_runs shows its runs with every step's log${p.detail.runId ? ` (this failure: run ${p.detail.runId})` : ""}; workspace_flow_docs is its language. Save the repair with workspace_save_flow and try it with workspace_run_flow (dry: true only). workspace_part_versions (kind flow, ref ${head}) shows earlier versions. A function it calls may be the cause: workspace_lambda_source / workspace_function_source.`,
    lambda: `It is the function (lambda) “${p.ref}”. workspace_lambda_source reads its code, its manifest and its versions; workspace_lambda_docs says how one is written. Save the repair with workspace_save_lambda. workspace_flows shows the flows that call it — a wrong input from one of them may be the cause.`,
    view: `It is the view “${tail || "?"}” of database ${head}. workspace_database_schema shows its views and their templates; workspace_view_template_docs is the view language. Repair it with workspace_update_database (update_view); workspace_view_versions shows earlier versions.`,
    widget: `It is a widget (page ${head}${tail ? `, block ${tail}` : ""}). workspace_widget reads and writes it, workspace_widget_docs says how one is written.`,
    sync: `It is the sync step “${p.ref}”. If a plugin's flow does this sync (workspace_flows lists flows named like “${p.ref}.sync”), read its runs with workspace_flow_runs and repair the flow or the function it calls. A sign-in that ran out or a service that is down is nothing to repair here: say what the person has to do (Menu → Sign-ins, or wait).`,
    page: `A page of Zeff failed to show (${p.ref || "?"}). Read the error and the stack. If something built in Zeff caused it (a view's template, a widget, a block on that page), repair that. If the stack points into Zeff's own code, it is for the developer.`,
    action: `A server call of Zeff failed (${p.ref || "?"}) with a mistake in the code. Read the stack. If something built in Zeff fed it something wrong (a view, a flow, a function), repair that; else it is for the developer.`,
    job: `It is a job of an agents board (row ${head}). The board's settings (its team, stages, step instructions) and the prompts in System → Prompts steer its agents: read them with workspace_board_agents and workspace_read_page; propose a change to them with workspace_propose_change (the user accepts it).`,
    task: `It is a job on the clock: “${tail || p.ref}” of the plugin “${head}”. If the plugin does it with a flow or a function (workspace_flows, workspace_lambdas — named after the plugin), read its runs and repair that. A job in Zeff's own code is for the developer.`,
    probe: `A check the plugin “${head}” keeps on what it set up stopped holding: “${tail || p.ref}”. The error says what it read. Find out why: something set up may have moved (a board renamed, a folder gone, a token run out). If a part built in Zeff (a flow, a function, a block of the plugin's package) reads it wrong, repair that part. If the cause is outside Zeff (a sign-in ran out, a server is down), change nothing and say what the person has to do — the plugin's setup step is where they do it.`,
    drift: `An outside answer came in a shape the part “${p.ref}” didn't expect — an API or a page changed. The sample below shows what came now (redacted). Repair the part that reads it (a flow, a function, a driver of a plugin: workspace_flows, workspace_lambdas, workspace_lambda_source) to read the new shape and keep reading the old one. A reader in Zeff's own code is for the developer.`,
    tool: `It is the tool “${tail.split("/").pop() || p.ref}” of the plugin “${head}” (its MCP server “${tail.split("/")[0] ?? "?"}”), which the agents' calls kept failing — the log lines below are what it was given and what it answered${p.detail.runId ? ` (the agent's run: ${p.detail.runId}, its log: /api/work/${p.detail.runId}/log)` : ""}. workspace_plugin_source reads the plugin whole: its server's code, its rules for the agents, its README. Find why: the tool may look for the wrong thing, wait too short, miss a case of the pages or the system it works on — or the agents call it wrong because its description or the plugin's rules say too little. Repair that in the plugin with workspace_save_plugin, keeping what works. The plugin is then switched off until the person switches it on again under Menu → Plugins — tell them so. A system that is down or a sign-in that ran out is nothing to repair here: say what the person has to do.`,
    other: `Find the part it is about with workspace_search, workspace_flows and workspace_lambdas.`,
  };
  return looks[p.kind];
}

/** The problem in a few lines: what failed, where, its error, the top of its stack and the last lines of its log. */
export function problemBlock(p: Problem): string {
  const lines = [
    `Problem ${p.id}: ${p.title}`,
    `Kind: ${p.kind}${p.ref ? ` (${p.ref})` : ""} — seen ${p.count}×, last ${p.lastAt.slice(0, 16).replace("T", " ")}${p.returned ? " — it came back after it was repaired before" : ""}`,
    ...(p.href ? [`Where: ${p.href}`] : []),
    `Error: ${cut(p.error, 700)}`,
    ...(p.detail.node ? [`Step: ${p.detail.node}`] : []),
    ...(p.detail.via ? [`Started by: ${p.detail.via}`] : []),
    ...(p.detail.input ? [`Input: ${cut(p.detail.input, 300)}`] : []),
    ...(p.detail.note ? [p.detail.note] : []),
    ...(p.detail.stack ? ["Stack (top):", cut(p.detail.stack.split("\n").slice(0, 8).join("\n"), 700)] : []),
    ...(p.detail.logs?.length ? ["Log (last lines):", cut(p.detail.logs.slice(-8).join("\n"), 600)] : []),
    ...(p.detail.sample ? ["What came (sample, redacted):", cut(p.detail.sample, 600)] : []),
    // (the situation itself is long: named here, read whole with workspace_problem_situation)
    ...(p.detail.situation ? [`Situation recorded: ${Object.keys(p.detail.situation).join(", ")} — read it with workspace_problem_situation (${p.id}) and reproduce it in a test first.`] : ["No situation recorded: reproduce it from the error, stack and log."]),
    ...(p.detail.env ? [`Environment: Zeff ${p.detail.env.zeff}${p.detail.env.build ? ` (build ${p.detail.env.build})` : ""}, Node ${p.detail.env.node}, ${p.detail.env.platform}/${p.detail.env.arch}, ${p.detail.env.tz}`] : []),
    ...(p.detail.seen?.length ? [`Its last times had ${p.detail.seen.length} other situation(s) — workspace_problem_situation shows them.`] : []),
    ...(p.owner ? [`Owner: ${p.owner.layer}${p.owner.plugin ? ` · ${p.owner.plugin}${p.owner.version ? ` ${p.owner.version}` : ""}` : ""}${p.owner.part ? ` · ${p.owner.part}` : ""}`] : []),
    ...(p.fix?.reply ? [`Repaired before: ${cut(p.fix.reply, 300)}`] : []),
    `(workspace_problems with id ${p.id} reads all of it.)`,
  ];
  return lines.join("\n");
}

/** What held before for problems like this one (memory.ts), and this repair's tries that didn't (with why) — for the next try. */
export async function experience(p: Problem, tries: NonNullable<ProblemFix["attempts"]> = []): Promise<string> {
  const { similarRepairs } = await import("./memory");
  const held = similarRepairs(p);
  const failed = tries.filter((a) => !a.kept);
  return [
    ...(held.length ? ["", "Repairs that held before, for problems like this one (try what worked first; check it fits):", ...held.map((l) => `- ${l.title}: ${cut(l.lesson, 300)}`)] : []),
    ...(failed.length
      ? ["", "Tries of this repair that did NOT work — they were taken back; do something else:", ...failed.map((a) => `- try ${a.n}: ${cut(a.reply ?? "", 200)} → ${a.unchanged ? "it changed nothing — the part is still broken: change it this time" : a.check?.why ? `still fails: ${cut(a.check.why, 200)}` : a.guard?.length ? `hid the failure: ${a.guard.join("; ")}` : "didn't hold"}`)]
      : []),
  ].join("\n");
}

/**
 * What the assistant is asked for a problem (the prompt page "problem-fix" with the problem filled in, or `instructions` — a variant
 * being compared, harness.ts). The problem is kept short (its whole: workspace_problems) — the rules after it are never cut.
 */
export async function fixRequest(p: Problem, tries: NonNullable<ProblemFix["attempts"]> = [], instructions?: string): Promise<string> {
  const { fillPrompt } = await import("@/lib/prompts");
  const vars = { problem: cut(problemBlock(p), 2500) + (await experience(p, tries)), look: lookFor(p) };
  if (instructions) return instructions.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (k in vars ? vars[k as keyof typeof vars] : m));
  return fillPrompt("problem-fix", FIX_INSTRUCTIONS, vars);
}

/** The page the assistant has open while it repairs (a flow's page, a view's database), so "this" means the part. */
function pageOf(p: Problem): number | undefined {
  const head = Number(p.ref.split(":")[0]);
  return (p.kind === "flow" || p.kind === "view" || p.kind === "widget") && Number.isInteger(head) && head > 0 ? head : undefined;
}

const g = globalThis as { __zeffProblemFixes?: Map<string, string> };
const running = () => (g.__zeffProblemFixes ??= new Map<string, string>());

/**
 * How a repair is started: by Zeff itself (src/rsi/auto-fix.ts) — then on trial (its undo entry held until it is kept or rolled back).
 * `attempts`: how many tries on trial at most (default MAX_ATTEMPTS); `instructions`: a variant of the prompt (harness.ts).
 */
export type FixOptions = { auto?: boolean; trial?: boolean; attempts?: number; instructions?: string };

/** Tries of one repair on trial at most: one whose check still fails, or which the guard names, is taken back and the next one told why. */
export const MAX_ATTEMPTS = 3;

/**
 * The repair started in the background (it takes minutes): the number of its job — chatJob(id) says how far it is. One per problem at
 * a time: asked again while it runs, the same job. When it ends the problem says what came of it — fixed (with the undo entry), for
 * the developer (the assistant said so), or open again (it failed). On trial (`trial`): what it changed is held — kept or rolled back
 * later (src/rsi/auto-fix.ts); one that changed nothing stays open, for someone to look at.
 */
export async function startProblemFix(id: number, account: string, /** A stand-in for the AI (tests). */ ask?: Parameters<typeof import("@/plugins/workspace/agent").workspaceChat>[2], opts: FixOptions = {}): Promise<{ job: string }> {
  const p = getProblem(id);
  if (!p) throw new Error(`There is no problem ${id}.`);
  const key = `${account}:${id}`;
  const { chatJob, startChatJob } = await import("@/plugins/workspace/chat-jobs");
  const known = running().get(key);
  if (known && chatJob(known) && !chatJob(known)!.done) return { job: known };
  const { workspaceChat } = await import("@/plugins/workspace/agent");
  const { asUndoable } = await import("@/plugins/workspace/actions/shared");
  const { answerLanguage } = await import("@/plugins/workspace/agent-run");
  const { checkPart, judge, failsCheck, withProvenRed } = await import("./verify");
  const { guardChange } = await import("./guard");
  setProblemStatus(id, "fixing");
  const since = new Date().toISOString();
  const job = startChatJob(async (onStep) => {
    try {
      // (red first: does the failure show when the part is asked again — without doing anything for real?)
      const before = await checkPart(p);
      const tries: NonNullable<ProblemFix["attempts"]> = [];
      const most = opts.trial ? Math.max(1, opts.attempts ?? MAX_ATTEMPTS) : 1;
      let out!: Awaited<ReturnType<typeof workspaceChat>> & { undoId: number | null };
      let check: ProblemFix["check"];
      let guard: string[] = [];
      for (let n = 1; n <= most; n++) {
        const request = await fixRequest(getProblem(id) ?? p, tries, opts.instructions);
        out = await asUndoable(`${opts.auto ? "Repair on trial" : "Repair"}: ${p.title}${n > 1 ? ` (try ${n})` : ""}`.slice(0, 120), () => workspaceChat([{ role: "user", text: request }], pageOf(p), ask, onStep, answerLanguage(), "builder"), "ai", opts.trial ? { hold: true } : {});
        if (!out.undoId) {
          // (nothing changed: on trial that is a try that didn't count — unless it was handed on: to the developer, or a proposal
          // only a person may apply; then changing nothing was right)
          const cur = getProblem(id);
          const { getProposal } = await import("@/lib/proposals");
          const handedOn = cur?.status === "developer" || (cur?.fix?.proposals ?? []).some((x) => getProposal(x)?.status === "open");
          if (!opts.trial || handedOn) break;
          tries.push({ n, at: new Date().toISOString(), undo: null, reply: cut(out.reply ?? "", 400), unchanged: true, kept: false });
          if (n === most) break;
          continue;
        }
        // (green after? and does the change look like it hides the failure instead?)
        check = judge(await withProvenRed(before, id, since), await checkPart(getProblem(id) ?? p));
        guard = await guardChange(out.undoId);
        const bad = failsCheck(check) || (opts.trial && guard.length > 0);
        tries.push({ n, at: new Date().toISOString(), undo: out.undoId, reply: cut(out.reply ?? "", 400), check, ...(guard.length ? { guard } : {}), kept: !bad });
        if (!bad || n === most || !opts.trial) break;
        // (taken back at once — the next try is told what this one did and why it didn't count)
        const { undo } = await import("@/os/apps");
        await undo(out.undoId).catch(() => undefined);
      }
      const last = tries.at(-1);
      // (on trial and no try counted: the last one taken back too — the problem waits for someone, with every try in its archive)
      const failedAll = !!opts.trial && !!last && !last.kept;
      if (failedAll && out.undoId) {
        const { undo } = await import("@/os/apps");
        await undo(out.undoId).catch(() => undefined);
      }
      const now = getProblem(id);
      const fix: ProblemFix = { ...(now?.fix ?? {}), at: new Date().toISOString(), reply: out.reply, undo: failedAll ? null : out.undoId };
      delete fix.check;
      delete fix.guard;
      if (check) fix.check = check;
      if (guard.length) fix.guard = guard;
      if (tries.length) fix.attempts = [...(now?.fix?.attempts ?? []), ...tries].slice(-12);
      delete fix.error;
      if (failedAll) fix.error = `None of the ${tries.length} tries repaired it — what they changed was taken back (${last!.unchanged ? "the last one changed nothing" : last!.check?.why ? `still fails: ${cut(last!.check.why, 200)}` : `it hid the failure: ${(last!.guard ?? []).join("; ")}`}).`;
      delete fix.kept;
      delete fix.rolledBack;
      delete fix.verifiedAt;
      delete fix.countAtChange;
      if (opts.auto) fix.auto = true;
      else delete fix.auto;
      if (opts.trial && out.undoId && !failedAll) fix.trial = true;
      else delete fix.trial;
      // (a change only a person may apply — a prompt page, a board's agents — proposed: open until it is applied under Review)
      const { getProposal } = await import("@/lib/proposals");
      const waiting = (fix.proposals ?? []).some((n) => getProposal(n)?.status === "open");
      // (on its own, and nothing changed: nothing to try — it waits for someone, with what the assistant said)
      const unchanged = !!opts.auto && (!out.undoId || failedAll);
      if (unchanged) fix.autoFailed = fix.at;
      if (now && now.status !== "developer" && !waiting && out.undoId && !failedAll) fix.countAtChange = now.count;
      setProblemStatus(id, now?.status === "developer" ? "developer" : waiting || unchanged || failedAll ? "open" : "fixed", fix);
      // (what it changed kept as a patch of its own — the Fixes tab: switched off and on, removed, sent back to the plugin)
      if (fix.undo) await (await import("./patches")).notePatch({ undo: fix.undo, problems: [id], title: p.title, origin: opts.auto ? "auto" : "fix", reply: out.reply });
      // (noted for the benchmark from real use — anonymous: ledger.ts)
      const ended = failedAll ? "failed" : now?.status === "developer" || waiting ? "handed" : !out.undoId ? "none" : "changed";
      const done = getProblem(id);
      if (done) (await import("./ledger")).noteRepair(done, tries, ended);
      return out;
    } catch (e) {
      const at = new Date().toISOString();
      setProblemStatus(id, "open", { ...(getProblem(id)?.fix ?? {}), at, error: e instanceof Error ? e.message : String(e), ...(opts.auto ? { auto: true, autoFailed: at } : {}) });
      const failed = getProblem(id);
      if (failed) (await import("./ledger")).noteRepair(failed, [], "error");
      throw e;
    } finally {
      running().delete(key);
    }
  });
  running().set(key, job);
  return { job };
}

/** What the assistant is asked when several problems are handed over at once (Fix all): the same rules, all of them side by side. */
export const FIX_ALL_INSTRUCTIONS = `Several things in Zeff went wrong. Look at them together, then repair them.

{{problems}}

How to look into each kind:
{{look}}

First look for what they have in common: problems of one part, or of parts that call each other (a flow, the function it runs, the sync that starts it), often have one cause — repair that once, not each symptom. Then the rest, one by one.

Rules:
- Strict TDD, red first, then green — always:
  1. Reproduce before you change anything: read the situation it failed in (workspace_problem_situation with its number: what the part was given, what its calls got, the environment) and save a test that fails NOW the way the problem does (workspace_repro_test — from_situation: true takes the recorded run; it is saved only when it is red).
  2. Repair the part — the smallest change.
  3. Run its tests (workspace_run_tests): the new one and every earlier one must be green. Red: your change didn't repair it — look again, don't weaken the test.
  When the part can't be tested this way (a view, a widget, a plugin's tool or driver): reproduce it as closely as its kind allows (a view's template is checked against its database; read the tool's arguments and answers in the situation) and say how you checked it.
- Change the smallest thing that repairs it, in what was built in Zeff: a view's template, a flow, a function (lambda), a block, a widget, a package's part. Keep what it does and how it looks; repair, don't rebuild.
- When the cause is how an AI step or a jobs board's agents are told to work — a prompt (workspace_prompts) or a board's agent settings (workspace_board_agents) — propose the change with workspace_propose_change (with the problem's number); a person applies it.
- Don't delete anyone's data. Don't widen what a flow or function may do — a flow's new permission is only asked for, the user grants it.
- What you write into a function stays switched off until the user switches it on — say so.
- When only a change to Zeff's own code can repair one: call workspace_problem_for_developer with that problem's number, what you found and the change you suggest — with the failing unit test that reproduces it from the recorded situation and environment (node:test, red before the fix, green after) — then go on with the others.
- When the cause is outside Zeff (a sign-in ran out, a server is down, a password changed): change nothing for it, and say what the person has to do.
- End with a short list for the person who pressed the button — one line per problem (its number): what was wrong, the test that showed it red, what you changed (or why nothing), and that its tests are green now.`;

/** Problems handed over in one session at most (the rest: a next Fix all). */
export const FIX_ALL_MAX = 25;

/** Problems one turn of the assistant looks at together, at most: a turn has 12 rounds — enough for a few, not for 18. */
export const FIX_GROUP_MAX = 5;

/**
 * The problems of one Fix all in groups that are looked at together — those of one plugin and kind (the pages, a probe, one plugin's
 * tools), so a cause they share is seen at once — each group at most FIX_GROUP_MAX, the largest first.
 */
export function fixGroups(ps: Problem[]): Problem[][] {
  const by = new Map<string, Problem[]>();
  for (const p of ps) {
    const key = `${p.owner?.plugin ?? p.ref.split(":")[0].split("/")[0]}|${p.kind}`;
    by.set(key, [...(by.get(key) ?? []), p]);
  }
  const out: Problem[][] = [];
  for (const g of [...by.values()].sort((a, b) => b.length - a.length)) for (let i = 0; i < g.length; i += FIX_GROUP_MAX) out.push(g.slice(i, i + FIX_GROUP_MAX));
  return out;
}

/** What the assistant is asked for several problems: each in short (its whole: workspace_problems), the looks of their kinds once. */
export async function fixAllRequest(ps: Problem[], earlier: string[] = []): Promise<string> {
  const { fillPrompt } = await import("@/lib/prompts");
  const each = Math.max(300, Math.floor(9000 / Math.max(1, ps.length)));
  // (what the session's earlier groups found — a cause they share may be repaired already)
  const before = earlier.length ? `\n\nEarlier in this session (other problems):\n${earlier.map((e) => cut(e, Math.floor(1500 / earlier.length) + 200)).join("\n")}` : "";
  const problems = ps.map((p) => cut(problemBlock(p), each)).join("\n\n") + before;
  const kinds = [...new Map(ps.map((p) => [p.kind, p])).values()];
  const look = kinds.map((p) => `- ${p.kind}: ${lookFor(p)}`).join("\n");
  return fillPrompt("problems-fix", FIX_ALL_INSTRUCTIONS, { problems, look });
}

const allKey = (account: string) => `${account}:all`;

/**
 * Fix all: the open problems (`ids`, at most FIX_ALL_MAX) handed to the assistant in ONE session — it sees them side by side, so a
 * cause they share is repaired once. Like 🩹 on each: red before and green after per problem (verify.ts), what it changed one undo
 * entry (the change card), each problem's status said by what came of it — fixed (changed, and its check doesn't still fail), for the
 * developer, a proposal waiting, or open again — and each noted in the ledger. One at a time per account: asked again while it runs,
 * the same job. Problems being repaired one by one already are left out.
 */
export async function startProblemsFix(ids: number[], account: string, /** A stand-in for the AI (tests). */ ask?: Parameters<typeof import("@/plugins/workspace/agent").workspaceChat>[2]): Promise<{ job: string; ids: number[] }> {
  const { chatJob, startChatJob } = await import("@/plugins/workspace/chat-jobs");
  const known = running().get(allKey(account));
  if (known && chatJob(known) && !chatJob(known)!.done) return { job: known, ids: [] };
  const busy = new Set([...running().keys()].filter((k) => k.startsWith(`${account}:`)).map((k) => Number(k.split(":")[1])));
  const ps = [...new Set(ids.map(Number))]
    .map((id) => getProblem(id))
    .filter((p): p is Problem => !!p && (p.status === "open" || p.status === "fixed") && !busy.has(p.id))
    .slice(0, FIX_ALL_MAX);
  if (!ps.length) throw new Error("There is no open problem to repair.");
  const { workspaceChat } = await import("@/plugins/workspace/agent");
  const { asUndoable } = await import("@/plugins/workspace/actions/shared");
  const { answerLanguage } = await import("@/plugins/workspace/agent-run");
  const { checkPart, judge, failsCheck, withProvenRed } = await import("./verify");
  const { guardChange } = await import("./guard");
  for (const p of ps) setProblemStatus(p.id, "fixing");
  const since = new Date().toISOString();
  const job = startChatJob(async (onStep) => {
    const before = new Map<number, Awaited<ReturnType<typeof checkPart>>>();
    // (what the box on the Problems page shows while it runs: each problem checked first (zeff.check-before), the AI's own steps, each
    // checked again (zeff.check-after) — one list, as the job's steps)
    const pre: import("@/plugins/workspace/agent").ChatStep[] = [];
    let ai: import("@/plugins/workspace/agent").ChatStep[] = [];
    const post: import("@/plugins/workspace/agent").ChatStep[] = [];
    const show = () => onStep?.([...pre, ...ai, ...post]);
    const said = (c: { checked: boolean; ok?: boolean; why?: string }) => (!c.checked ? "no check for this kind" : c.ok ? "works" : `fails${c.why ? `: ${cut(c.why, 120)}` : ""}`);
    try {
      for (const p of ps) {
        const c = await checkPart(p);
        before.set(p.id, c);
        pre.push({ tool: "zeff.check-before", summary: `${p.id} · ${cut(p.title, 80)} — ${said(c)}`, ok: true });
        show();
      }
      // (the problems in groups of related ones, each a turn of the assistant of its own — all in one action: one undo entry, one patch)
      const groups = fixGroups(ps.map((p) => getProblem(p.id) ?? p));
      const found: string[] = [];
      const out = await asUndoable(`Repair of ${ps.length} problems`, async () => {
        const replies: string[] = [];
        let done: import("@/plugins/workspace/agent").ChatStep[] = [];
        for (const [i, g] of groups.entries()) {
          const head = { tool: "zeff.group", summary: `${i + 1}/${groups.length} · ${g.map((p) => p.id).join(", ")} — ${cut(g[0].title, 60)}${g.length > 1 ? ` (+${g.length - 1})` : ""}`, ok: true };
          done = [...done, head];
          ai = done;
          show();
          const request = await fixAllRequest(g.map((p) => getProblem(p.id) ?? p), found);
          const r = await workspaceChat([{ role: "user", text: request }], undefined, ask, (s) => ((ai = [...done, ...s]), show()), answerLanguage(), "builder");
          done = [...done, ...r.steps];
          ai = done;
          replies.push(r.reply);
          found.push(`- ${g.map((p) => p.id).join(", ")}: ${cut(r.reply, 400)}`);
        }
        return { reply: replies.join("\n\n"), steps: done, changed: false };
      }, "ai");
      const guard = out.undoId ? await guardChange(out.undoId) : [];
      const { getProposal } = await import("@/lib/proposals");
      const { noteRepair } = await import("./ledger");
      for (const p of ps) {
        const now = getProblem(p.id) ?? p;
        const after = out.undoId ? await checkPart(now) : null;
        const check = after ? judge(await withProvenRed(before.get(p.id)!, p.id, since), after) : undefined;
        const fix: ProblemFix = { ...(now.fix ?? {}), at: new Date().toISOString(), reply: out.reply, undo: out.undoId };
        for (const k of ["check", "guard", "error", "kept", "rolledBack", "verifiedAt", "countAtChange", "auto", "trial", "autoFailed"] as const) delete fix[k];
        if (check) fix.check = check;
        if (guard.length) fix.guard = guard;
        const waiting = (fix.proposals ?? []).some((n) => getProposal(n)?.status === "open");
        // (what came of it for this problem, said as such — the box counts them: works, still fails, with the developer, a proposal waits,
        // changed without a check for its kind, unchanged)
        const outcome = now.status === "developer" ? "developer" : waiting ? "proposed" : check && failsCheck(check) ? "fails" : after?.checked && after.ok ? "works" : out.undoId ? "changed" : "unchanged";
        const words = { developer: "handed to the developer", proposed: "a change proposed — it waits for you", fails: `still fails${after?.why ? `: ${cut(after.why, 120)}` : ""}`, works: "works now", changed: "something was changed — no check for this kind", unchanged: "nothing was changed for it" }[outcome];
        post.push({ tool: `zeff.after-${outcome}`, summary: `${p.id} · ${cut(p.title, 80)} — ${words}`, ok: outcome !== "fails" });
        show();
        // (fixed: something changed and its own check doesn't still fail — a check without a verdict counts as the single 🩹's does)
        const fixed = !!out.undoId && !(check && failsCheck(check)) && now.status !== "developer" && !waiting;
        if (fixed) fix.countAtChange = now.count;
        setProblemStatus(p.id, now.status === "developer" ? "developer" : fixed ? "fixed" : "open", fix);
        const done = getProblem(p.id);
        if (done) noteRepair(done, [{ n: 1, at: fix.at!, undo: out.undoId, reply: cut(out.reply ?? "", 400), ...(check ? { check } : {}), ...(guard.length ? { guard } : {}), kept: fixed, ...(out.undoId ? {} : { unchanged: true }) }], now.status === "developer" || waiting ? "handed" : !out.undoId ? "none" : check && failsCheck(check) ? "failed" : "changed");
      }
      if (out.undoId) await (await import("./patches")).notePatch({ undo: out.undoId, problems: ps.map((p) => p.id), title: `Repair of ${ps.length} problems`, origin: "fix-all", reply: out.reply });
      return out;
    } catch (e) {
      const at = new Date().toISOString();
      for (const p of ps) {
        const now = getProblem(p.id);
        if (now?.status === "fixing") setProblemStatus(p.id, "open", { ...(now.fix ?? {}), at, error: e instanceof Error ? e.message : String(e) });
      }
      throw e;
    } finally {
      running().delete(allKey(account));
    }
  });
  running().set(allKey(account), job);
  return { job, ids: ps.map((p) => p.id) };
}
