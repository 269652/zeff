/**
 * What every element of a view that runs something (run=, do=, an assistant request) shows at once on its click: a turning ring while it
 * runs (and no second click), then ✓ when it went through or ✗ when it failed (its notice says why) — the click was taken, and how it went.
 * On the element itself (data-zeff-busy / data-zeff-result; globals.css draws them), whatever piece of the view language it is: a pill, a
 * link-like text, a line. Generic: no view needs to say anything for it.
 */
const doesWork = (a: Record<string, string>) => !!(a.run || a.do || a.action === "run" || a.action === "do" || a.action === "assistant");

export async function withClickFeedback(a: Record<string, string>, el: Element | null | undefined, work: () => void | Promise<boolean | void>): Promise<boolean | void> {
  if (!doesWork(a) || !(el instanceof HTMLElement)) return work();
  if (el.dataset.zeffBusy) return;
  el.dataset.zeffBusy = "1";
  delete el.dataset.zeffResult;
  let ok: boolean | void;
  try {
    ok = await work();
  } catch {
    ok = false;
  } finally {
    delete el.dataset.zeffBusy;
  }
  // (cancelled at its confirm, or nothing to tell: as it was)
  if (ok === undefined) return ok;
  el.dataset.zeffResult = ok ? "ok" : "bad";
  setTimeout(() => delete el.dataset.zeffResult, ok ? 2500 : 4000);
  return ok;
}
