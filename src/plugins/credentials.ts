import { getSqlite } from "@/db";
import { currentAccountId } from "@/db/accounts";
import { storedSecrets } from "@/kernel/secrets";
import { unseal } from "@/kernel/seal";
import { REDACTED } from "@/lib/boundaries/shared";
import { pluginSecretDefs } from "./secrets-modules";

/**
 * The credentials this account holds — passwords, tokens and keys — cut out of what goes to an AI (llm/run.ts before every prompt, the
 * routines' agent), whatever the data boundaries say of the text around them, and also for the local AI: a credential never reaches an
 * AI. Where they are: Settings → Secrets (those that are secrets — not an address or a login a plugin keeps there), the same names in
 * `.env` and the variables named like a credential (…_TOKEN, …_PASSWORD, …_API_KEY), the flows' secrets, the plugins' secret settings.
 * In clear only here, only for cutting: never shown, never logged, never in an action's answer (ai.guard says how many). Made again
 * every 30 seconds, per account. Server only.
 */

/** Shorter values are left (they would cut ordinary words); ai.guard counts them. */
export const MIN_CREDENTIAL = 6;
const TTL_MS = 30000;
const ENV_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|PAT|CREDENTIALS?)$/i;

type Kept = { account: string; at: number; all: string[] };
const g = globalThis as { __zeffCredentials?: Kept };

/** Every credential, the longest first (a shorter one inside a longer one is cut with it) — `all`: also those too short to cut. */
function collect(): string[] {
  const values: string[] = [];
  // (Settings → Secrets: what a plugin declares as not secret — an address, a login — stays)
  const defs = pluginSecretDefs();
  const notSecret = new Set(defs.filter((d) => !d.secret).map((d) => d.name));
  for (const s of storedSecrets()) if (!notSecret.has(s.name)) values.push(s.value);
  // (.env: the secrets declared, and what is named like a credential)
  const named = new Set(defs.filter((d) => d.secret).map((d) => d.name));
  for (const [k, v] of Object.entries(process.env)) if (v && (named.has(k) || ENV_NAME.test(k))) values.push(v.trim());
  // (the flows' secrets — their own table, in clear)
  try {
    for (const r of getSqlite().prepare("select value from ws_flow_secrets").all() as { value: string }[]) values.push(String(r.value ?? "").trim());
  } catch {
    // (no flows yet)
  }
  // (the plugins' secret settings: sealed in their preference)
  try {
    for (const r of getSqlite().prepare("select value from prefs where key like 'ext:settings:%'").all() as { value: string }[]) {
      const stored = JSON.parse(r.value) as Record<string, unknown>;
      for (const v of Object.values(stored ?? {})) {
        if (!v || typeof v !== "object" || typeof (v as { enc?: unknown }).enc !== "string") continue;
        try {
          values.push(unseal((v as { enc: string }).enc).trim());
        } catch {
          // (the key changed: set it again)
        }
      }
    }
  } catch {
    // (unreadable: nothing from there)
  }
  return [...new Set(values.filter(Boolean))].sort((a, b) => b.length - a.length);
}

/** Every credential this account holds (also those too short to cut). Only for cutting and counting. */
export function credentialTexts(): string[] {
  const account = currentAccountId();
  const hit = g.__zeffCredentials;
  if (hit && hit.account === account && Date.now() - hit.at < TTL_MS) return hit.all;
  const all = collect();
  g.__zeffCredentials = { account, at: Date.now(), all };
  return all;
}

/** The text with every credential (of at least MIN_CREDENTIAL characters) cut out. Nothing to cut: unchanged. */
export function cutCredentials(text: string): string {
  let out = text;
  for (const c of credentialTexts()) if (c.length >= MIN_CREDENTIAL && out.includes(c)) out = out.split(c).join(REDACTED);
  return out;
}

/** Forget what was read (a secret saved or removed — and the tests). */
export const forgetCredentials = (): void => {
  delete g.__zeffCredentials;
};
