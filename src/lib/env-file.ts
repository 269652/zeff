import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * The checkout's `.env` as the setup sees it: the addresses it may fill in from there (Jira, Confluence, GitLab — never a token, never
 * another key), and, when there is no `.env` yet, one made from `.env.example` with the addresses the person confirmed. Read anew each
 * time (a `.env` made after Zeff started is in no process's environment yet — the values made are put there too). Server only.
 */

/** The keys the setup reads and writes: addresses only. */
export const ADDRESS_KEYS = ["JIRA_URL", "CONFLUENCE_URL", "GITLAB_URL"] as const;
export type AddressKey = (typeof ADDRESS_KEYS)[number];
export type Addresses = Partial<Record<AddressKey, string>>;

const dir = () => process.env.ZEFF_ENV_DIR || process.cwd();
const envPath = () => path.join(/*turbopackIgnore: true*/ dir(), ".env");
const examplePath = () => path.join(/*turbopackIgnore: true*/ dir(), ".env.example");
const isAddress = (v: string) => /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v);
const tidy = (v: string) => v.trim().replace(/\/+$/, "");

const read = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** Whether the checkout has a `.env`. */
export const envFileExists = (): boolean => fs.existsSync(envPath());

/** The addresses `.env` sets (only those that are addresses). */
export function envAddresses(): Addresses {
  const text = read(envPath());
  if (text === null) return {};
  const all = parseEnv(text) as Record<string, string>;
  return Object.fromEntries(ADDRESS_KEYS.flatMap((k) => (all[k] && isAddress(tidy(all[k])) ? [[k, tidy(all[k])]] : [])));
}

/** The example addresses `.env.example` gives — also its commented lines ("# JIRA_URL=https://jira.example.com"). */
export function exampleAddresses(): Addresses {
  const text = read(examplePath());
  if (text === null) return {};
  const out: Addresses = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*#?\s*([A-Z][A-Z0-9_]*)\s*=\s*(\S+)/.exec(line);
    if (!m || !(ADDRESS_KEYS as readonly string[]).includes(m[1]) || out[m[1] as AddressKey]) continue;
    const v = tidy(m[2].replace(/^["']|["']$/g, ""));
    if (isAddress(v)) out[m[1] as AddressKey] = v;
  }
  return out;
}

/**
 * A `.env` made from `.env.example` (all of it, its comments too), with these addresses set — a line that names one (commented or not)
 * becomes it, one it lacks is added at the end. Never over an existing `.env`. The addresses are put into this process's environment
 * too, so they count at once. Where it is.
 */
export function createEnvFile(values: Addresses): string {
  if (envFileExists()) throw new Error("There is a .env already — it is left as it is.");
  const set = Object.entries(values).flatMap(([k, v]) => ((ADDRESS_KEYS as readonly string[]).includes(k) && v && isAddress(tidy(v)) ? [[k as AddressKey, tidy(v)] as const] : []));
  let text = read(examplePath()) ?? "";
  for (const [k, v] of set) {
    const line = new RegExp(`^[ \\t]*#?[ \\t]*${k}[ \\t]*=.*$`, "m");
    text = line.test(text) ? text.replace(line, `${k}=${v}`) : `${text.replace(/\s*$/, "\n")}${k}=${v}\n`;
  }
  fs.writeFileSync(envPath(), text);
  for (const [k, v] of set) if (!process.env[k]?.trim()) process.env[k] = v;
  return envPath();
}
