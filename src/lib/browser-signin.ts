import { execFile } from "node:child_process";
import path from "node:path";

/**
 * Who is signed in at a site in this account's automation Chrome — asked through the site's own "who am I" address with your session
 * there (scripts/browser-who.mjs): what a setup step shows with its check mark, and checks again and again while you sign in. Never a
 * token, never anything typed. `open`: a tab may be opened at the site (a step's first look); without it only a tab already there is
 * asked and nothing in the browser changes. Server only.
 */

export type SiteCheck = { key: string; base: string; me: string };
/** user: signed in (as whom); signin: not yet (or a sign-in page elsewhere); closed: no tab on the site (asked without open). */
export type SiteSignIn = { user?: string; signin?: boolean; closed?: boolean; error?: string };

export function whoIsSignedIn(sites: SiteCheck[], opts: { open?: boolean } = {}): Promise<Record<string, SiteSignIn>> {
  return new Promise((resolve) => {
    void import("@/plugins/drivers").then(({ automationEnv }) => {
      const script = path.join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "browser-who.mjs");
      const all = (error: string) => Object.fromEntries(sites.map((s) => [s.key, { error }]));
      execFile(process.execPath, [script, JSON.stringify({ targets: sites, open: opts.open === true })], { timeout: opts.open ? 90000 : 30000, windowsHide: true, maxBuffer: 256 * 1024, env: { ...process.env, ...automationEnv() } }, (err, stdout) => {
        try {
          const out = JSON.parse(String(stdout ?? "")) as { results?: Record<string, SiteSignIn>; error?: string };
          resolve(out.results ?? all(out.error ?? "no answer"));
        } catch {
          resolve(all(err ? String(err.message).split("\n")[0].slice(0, 300) : "The automation Chrome didn't answer."));
        }
      });
    });
  });
}
