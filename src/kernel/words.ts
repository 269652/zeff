import { translate, type Vars } from "@/lib/i18n/shared";

/**
 * The kernel's texts in the account's language: the language is the account's setting (lib/i18n/server reads it from the prefs), and
 * that module tells the kernel how once it is loaded (`setTranslator`) — it is imported almost everywhere. Until then, and in a
 * script without it, the English text itself. The kernel does not import it: it reads accounts and prefs, which are the kernel's,
 * and that import closed a cycle (the accounts ↔ i18n) in which a module could read currentAccountId before it was there.
 * Texts are still t("…") literals, so scripts/i18n.mts finds them as everywhere.
 */
type Translate = (text: string, vars?: Vars) => string;
type Kept = { __zeffKernelTranslate?: Translate };

export function setTranslator(fn: Translate): void {
  (globalThis as Kept).__zeffKernelTranslate = fn;
}

export function t(text: string, vars?: Vars): string {
  const fn = (globalThis as Kept).__zeffKernelTranslate;
  return fn ? fn(text, vars) : translate("en", text, vars);
}
