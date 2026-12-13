import { partWentWell, recordProblem } from "@/kernel/problems";
import { accountsInstalled, activeAccountId, listAccounts } from "@/kernel/storage/accounts";

/**
 * The clock (docs/kernel-and-os.md): work that comes again and again — a turn, then the next one `ms` after it ended (never two at
 * once), the first `firstAfterMs` after it was started. It knows no feature: the OS starts its turns (os/scheduler.ts), the plugins say
 * what runs in them (their scheduled tasks and sync jobs). A turn that throws is a problem (kind task, `clock:<id>`) and the next one
 * comes all the same; one that runs well again ends it. Once per id and process (the server's layers share it on globalThis): started
 * again, the newer work runs from its next turn on. Its timers keep no process alive. Server only.
 */
type Turn = { ms: number; run: () => unknown; failing: boolean };
const turns = ((globalThis as { __zeffClock?: Map<string, Turn> }).__zeffClock ??= new Map<string, Turn>());

export function every(id: string, opts: { ms: number; firstAfterMs?: number }, run: () => unknown): void {
  const known = turns.get(id);
  if (known) {
    known.ms = opts.ms;
    known.run = run;
    return;
  }
  // (failing at first: the first turn that runs well ends a problem left from before a restart)
  const turn: Turn = { ms: opts.ms, run, failing: true };
  turns.set(id, turn);
  const next = async () => {
    try {
      await turn.run();
      if (turn.failing) partWentWell("task", `clock:${id}`);
      turn.failing = false;
    } catch (e) {
      turn.failing = true;
      console.error(`[clock ${id}]`, e);
      recordProblem({
        kind: "task",
        ref: `clock:${id}`,
        title: `The clock's turn “${id}” failed`,
        error: e instanceof Error ? e.message : String(e),
        detail: { via: "the clock", ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) },
        owner: { layer: "kernel", part: `clock ${id}` },
      });
    } finally {
      setTimeout(next, turn.ms).unref();
    }
  };
  setTimeout(next, opts.firstAfterMs ?? opts.ms).unref();
}

/** The accounts the clock works in: every one but the demo's (its sample data stay as they are); without accounts, the active one. */
export function clockAccounts(): { id: string; name: string }[] {
  return accountsInstalled() ? listAccounts().filter((a) => !a.demo) : [{ id: activeAccountId(), name: "" }];
}
