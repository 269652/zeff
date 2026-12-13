import { accountChrome } from "@/kernel/storage/accounts";

/**
 * The automation Chrome — the browser Zeff works in, one per account (its own sign-ins): where its debug endpoint is, whether it
 * answers, and the environment a driver gets to reach it. A connection of the kernel's (docs/kernel-and-os.md); the drivers that run
 * in it are the plugins' (plugins/drivers.ts). Server only.
 */

const ENDPOINTS = ["CHRONO_CDP_ENDPOINT", "TEAMS_CDP_ENDPOINT", "GITLAB_CDP_ENDPOINT", "OUTLOOK_CDP_ENDPOINT", "GMAIL_CDP_ENDPOINT", "WHATSAPP_CDP_ENDPOINT", "KEEP_CDP_ENDPOINT", "GCAL_CDP_ENDPOINT"] as const;

/**
 * The environment a driver runs in: the automation Chrome of the account it runs for (each
 * account its own — its own sign-ins), unless the server was started with an endpoint set.
 */
export function automationEnv(): Record<string, string> {
  const c = accountChrome();
  const env: Record<string, string> = {};
  for (const k of ENDPOINTS) if (!process.env[k]) env[k] = c.endpoint;
  if (c.profile) env.ZEFF_CHROME_PROFILE = c.profile;
  return env;
}

/** The automation Chrome's debug endpoint for one service (its own env setting first), of the account this runs for. */
export const automationCdp = (service?: "teams" | "gitlab" | "outlook" | "gmail" | "whatsapp" | "keep") =>
  (service && process.env[`${service.toUpperCase()}_CDP_ENDPOINT`]) || process.env.CHRONO_CDP_ENDPOINT || accountChrome().endpoint;

/** Whether a Chrome debug endpoint answers (its /json/version) — nothing is started for it. */
export const cdpUp = (endpoint: string, timeoutMs = 3000): Promise<boolean> =>
  fetch(`${endpoint.replace(/\/+$/, "")}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })
    .then((r) => r.ok)
    .catch(() => false);

/** Whether the automation Chrome of this account runs (the endpoint of one service, as `automationCdp`). */
export const automationUp = (service?: Parameters<typeof automationCdp>[0], timeoutMs?: number): Promise<boolean> =>
  cdpUp(automationCdp(service), timeoutMs);
