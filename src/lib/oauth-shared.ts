/**
 * The shared mechanics of an OAuth sign-in (authorization code with PKCE), used by the connectors
 * (lib/connectors/oauth.ts) and the external plugins' sign-ins (lib/ext/oauth.ts) alike: the random
 * values, and the token endpoint's POST. Server only.
 */
import crypto from "node:crypto";

const b64url = (b: Buffer) => b.toString("base64url");

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(48));
  return { verifier, challenge: b64url(crypto.createHash("sha256").update(verifier).digest()) };
}

export const newState = () => b64url(crypto.randomBytes(24));

export type OAuthTokenResponse = { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; id_token?: string; error?: string; error_description?: string };

/** The token endpoint's form POST — the same for the code exchange and every refresh. */
export async function oauthTokenRequest(url: string, body: Record<string, string>, messages: { invalidGrant: string }): Promise<OAuthTokenResponse> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(30000) });
  const json = (await res.json().catch(() => ({}))) as OAuthTokenResponse;
  if (!res.ok || json.error) {
    if (json.error === "invalid_grant") throw new Error(messages.invalidGrant);
    throw new Error(`${json.error ?? res.status}${json.error_description ? `: ${json.error_description}` : ""}`);
  }
  return json;
}
