import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BASE_DIR } from "@/kernel/storage/accounts";

/**
 * Sealing a secret (AES-256-GCM) with a key in a file of its own beside the data (`<data>/.secret-key`), never in the database: a
 * copied database alone gives no secret away. The secrets store (kernel/secrets.ts) and a plugin's secret settings
 * (lib/ext/plugin-settings.ts) keep what they keep this way. Server only.
 */

const keyFile = () => path.join(/*turbopackIgnore: true*/ BASE_DIR, ".secret-key");

/** The key secrets are encrypted with: made once, kept beside the data (only this user may read it). */
function secretKey(): Buffer {
  try {
    const k = fs.readFileSync(/*turbopackIgnore: true*/ keyFile());
    if (k.length === 32) return k;
  } catch {
    /* (not made yet) */
  }
  const k = crypto.randomBytes(32);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(keyFile()), { recursive: true });
  fs.writeFileSync(/*turbopackIgnore: true*/ keyFile(), k, { mode: 0o600, flag: "wx" });
  return k;
}

export function seal(text: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
}

export function unseal(sealed: string): string {
  const raw = Buffer.from(sealed.replace(/^v1:/, ""), "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
