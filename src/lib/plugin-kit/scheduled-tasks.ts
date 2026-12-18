import type { ChangeTopic } from "@/kernel/events";
import { extensionPoint } from "./extension-point";

/**
 * What runs by the clock, once a minute, in every account (os/scheduler.ts, on the kernel's clock) — or, `fast`, every few seconds.
 * A plugin contributes its periodic work from its server.ts — its automations due, its folders read,
 * its snapshots taken — instead of the scheduler knowing and calling each plugin's function itself.
 * A task runs only while its plugin is installed (the point's list() says so), each in its own try:
 * one failing task never stops the others.
 */
export type ScheduledTask = {
  /** Its name in the server's log when it fails ("pipelines"). */
  id: string;
  /** True: not started by the clock in safe mode (Zeff's own automations don't run by themselves then). */
  safeModeOff?: boolean;
  /** True: every few seconds (from half a minute after the start), not once a minute — work kept close to live (the flows' watches). */
  fast?: boolean;
  /**
   * Also run soon after a change of these kinds (the change bus's topics: "work" — a worker's run or session, "todos" …): once it has
   * been quiet for 3 s, at most 15 s after the first — in the account it was made in. What waits for a worker to finish is taken in
   * then, not on the next minute. The minute's turn stays.
   */
  after?: ChangeTopic[];
  /**
   * How long the clock's turn waits for it (default: 3 minutes, fast tasks 30 s). Longer: the turn goes on with the other tasks, this one
   * keeps running by itself (never started twice) and is a problem of its plugin ("hung") until it ends — one task that hangs never
   * stops the others (an agent board's jobs, the reminders) any more.
   */
  waitMs?: number;
  run: () => void | Promise<void>;
};

const WAIT_MS = 3 * 60_000;
const FAST_WAIT_MS = 30_000;

export const scheduledTasks = extensionPoint<ScheduledTask[]>("core.scheduledTasks");

/** The tasks that ran well since this process started, by account (and not failed since): their problem is ended already. */
const wentWell = ((globalThis as { __zeffTasksWentWell?: Set<string> }).__zeffTasksWentWell ??= new Set<string>());

/** " privat" — the account the current task runs in, for a log line ("" when there are no named accounts). */
export async function accountTag(): Promise<string> {
  const { activeAccountId, listAccounts } = await import("@/db/accounts");
  const name = listAccounts().find((a) => a.id === activeAccountId())?.name ?? "";
  return name ? ` ${name}` : "";
}

/** The tasks at work now, by account and task — with whether they were asked again meanwhile. */
const running = ((globalThis as { __zeffTasksRunning?: Map<string, { done: Promise<boolean>; again: boolean }> }).__zeffTasksRunning ??= new Map());

/**
 * One task's turn in the current account, in its own try: a task that fails is a problem of its plugin (lib/problems, kind task:
 * `<plugin>:<task>`), with its stack; one that runs well again ends it. Never two turns of one task at once in an account: asked while it
 * runs (the minute's turn and a change's), it runs once more after — and the one asking waits for that. True: it ran well.
 */
export async function runScheduledTask(plugin: string, task: ScheduledTask, via = "the clock"): Promise<boolean> {
  const { currentAccountId } = await import("@/kernel/storage/accounts");
  const account = currentAccountId();
  const ref = `${plugin}:${task.id}`;
  const key = `${account} ${ref}`;
  const busy = running.get(key);
  if (busy) {
    busy.again = true;
    return busy.done;
  }
  const once = async (): Promise<boolean> => {
    const { recordProblem, partWentWell } = await import("@/kernel/problems");
    try {
      await task.run();
      // (ended once, the first time it runs well in this process or after it failed — not a write each turn: fast tasks turn every 5 s)
      if (!wentWell.has(key)) partWentWell("task", ref);
      wentWell.add(key);
      return true;
    } catch (e) {
      wentWell.delete(key);
      console.error(`[${task.id}]`, e);
      recordProblem({ kind: "task", ref, title: `The job “${task.id}” of ${plugin} failed`, error: e instanceof Error ? e.message : String(e), detail: { via, situation: { task: task.id, plugin, via }, ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) }, owner: { layer: plugin === "workspace" || plugin === "core" || plugin.startsWith("core:") ? "os" : "app", plugin, part: `task ${task.id}` } });
      return false;
    }
  };
  const entry = { again: false, done: Promise.resolve(true) };
  entry.done = (async () => {
    let ok: boolean;
    do {
      entry.again = false;
      ok = await once();
    } while (entry.again);
    return ok;
  })().finally(() => running.delete(key));
  running.set(key, entry);
  return entry.done;
}

/**
 * One turn of the clock's tasks in the current account: each installed plugin's, in its own try (runScheduledTask). Safe mode: the tasks
 * marked safeModeOff sit out. `fast`: the fast tasks' turn, else the minute's.
 */
export async function runScheduledTasks(opts: { safe?: boolean; fast?: boolean } = {}): Promise<{ ran: number; failed: number }> {
  let ran = 0;
  let failed = 0;
  for (const { plugin, impl: tasks } of scheduledTasks.list()) {
    for (const task of tasks) {
      if (opts.safe && task.safeModeOff) continue;
      if (!!task.fast !== !!opts.fast) continue;
      ran++;
      if (!(await withinWait(plugin, task, runScheduledTask(plugin, task)))) failed++;
    }
  }
  return { ran, failed };
}

/**
 * The clock's turn waits for a task only so long (its `waitMs`): past that, the turn goes on and the task is a problem of its plugin —
 * that it hangs, for how long the turn waited; ended once it is through (runScheduledTask). Still at work at the next turn: skipped, not
 * waited for again. False: it failed or still hangs.
 */
const hanging = ((globalThis as { __zeffTasksHanging?: Set<string> }).__zeffTasksHanging ??= new Set<string>());
async function withinWait(plugin: string, task: ScheduledTask, done: Promise<boolean>): Promise<boolean> {
  const { currentAccountId } = await import("@/kernel/storage/accounts");
  const key = `${currentAccountId()} ${plugin}:${task.id}`;
  if (hanging.has(key)) return false;
  const ms = task.waitMs ?? (task.fast ? FAST_WAIT_MS : WAIT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((r) => {
    timer = setTimeout(() => r("late"), ms);
    timer.unref?.();
  });
  const r = await Promise.race([done, late]);
  clearTimeout(timer);
  if (r !== "late") return r;
  hanging.add(key);
  const { recordProblem, partWentWell } = await import("@/kernel/problems");
  const ref = `${plugin}:${task.id}`;
  // (through after all: its problem ends when it went well — failed, runScheduledTask recorded that)
  void done.then((ok) => {
    hanging.delete(key);
    if (ok) partWentWell("task", ref);
  });
  recordProblem({
    kind: "task",
    ref,
    title: `The job “${task.id}” of ${plugin} hangs`,
    error: `It has been running for more than ${Math.round(ms / 1000)} s — the clock's other jobs went on without it.`,
    detail: { via: "the clock", waitedMs: ms },
    owner: { layer: plugin === "workspace" || plugin === "core" || plugin.startsWith("core:") ? "os" : "app", plugin, part: `task ${task.id}` },
  });
  return false;
}

/**
 * The tasks that follow a change (their `after`): each run soon after a change of its kind went quiet — 3 s without another, at most 15 s
 * after the first — in the account it was made in (`run`: how the scheduler runs it there; it knows the accounts and safe mode). Returns
 * how to stop. Only the process whose clock runs the tasks follows the changes.
 */
export function followChanges(onChange: (fn: (topic: ChangeTopic) => void) => () => void, account: () => string, run: (account: string, topic: ChangeTopic, tasks: { plugin: string; task: ScheduledTask }[]) => void, timing = { quietMs: 3000, mostMs: 15000 }): () => void {
  const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; first: number }>();
  // (which topics any task follows: looked up at most every 10 s — a change comes many times a second while a worker writes)
  let followed: { at: number; topics: Set<ChangeTopic> } = { at: 0, topics: new Set() };
  const topics = () => {
    if (Date.now() - followed.at > 10000) followed = { at: Date.now(), topics: new Set(scheduledTasks.list().flatMap((c) => c.impl.flatMap((t) => t.after ?? []))) };
    return followed.topics;
  };
  const off = onChange((topic) => {
    if (!topics().has(topic)) return;
    const who = account();
    const key = `${who} ${topic}`;
    const was = waiting.get(key);
    if (was) clearTimeout(was.timer);
    const first = was?.first ?? Date.now();
    const timer = setTimeout(
      () => {
        waiting.delete(key);
        const tasks = scheduledTasks.list().flatMap((c) => c.impl.filter((t) => t.after?.includes(topic)).map((task) => ({ plugin: c.plugin, task })));
        if (tasks.length) run(who, topic, tasks);
      },
      Math.max(0, Math.min(timing.quietMs, first + timing.mostMs - Date.now())),
    );
    timer.unref?.();
    waiting.set(key, { timer, first });
  });
  return () => {
    off();
    for (const w of waiting.values()) clearTimeout(w.timer);
    waiting.clear();
  };
}
