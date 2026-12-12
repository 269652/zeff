import { extensionPoint } from "@/lib/plugin-kit/extension-point";

/**
 * The sign-in pages of the backends Zeff knows — per kind of CMS, the fields as its login page has them: Zeff's "Test login" fills them
 * without guessing, and an agent is told them (no trying field after field). The kinds come from plugins (the TYPO3 plugin brings
 * TYPO3's): `signInFormsPoint`. An environment's `cms` ("TYPO3", "TYPO3 GSB 11" …) picks one; none given, the page tells which
 * (`detect`). Each entry as seen on a real login page — add one the same way, looked at first.
 * Server only; read after `@/plugins/contributions` is imported.
 */
export type SignInForm = {
  id: string;
  label: string;
  /** What an environment's `cms` says for it. */
  names: RegExp;
  /** On the page only when it is this one's sign-in. */
  detect: string;
  user: string;
  password: string;
  submit: string;
  /** Shows when a sign-in is refused (the form stays). */
  error: string;
  /** Hidden fields of its form that look like a login's but aren't (not to be filled). */
  notes?: string;
  /**
   * A hidden field the page's own script copies the password into on submit — and sends instead of the visible one. Filled with it as well:
   * a sign-in sent before the script is ready (a page from the cache, a fast click) would send it empty, and be refused whatever the password.
   */
  passwordAlso?: string;
};

export const signInFormsPoint = extensionPoint<SignInForm[]>("core.signInForms");

/** The sign-in forms of the plugins that are on. */
export function signInForms(): SignInForm[] {
  return signInFormsPoint.list().flatMap((c) => c.impl);
}

/** The sign-in of an environment's CMS by its name (none known: null). */
export function signInFormOf(cms: string | null | undefined): SignInForm | null {
  return cms ? (signInForms().find((f) => f.names.test(cms)) ?? null) : null;
}
