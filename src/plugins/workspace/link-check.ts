/** Whether a test link's page answers now. Server only. */
import http from "node:http";
import https from "node:https";

/** A host of this machine or its development setup: its certificate is often its own (DDEV), so it isn't checked. */
const LOCAL = /^(localhost|127(\.\d+){3}|\[::1\]|[^.]+|.+\.(docker|local|test|localhost|ddev\.site))$/i;

export type LinkState = { ok: boolean; status: number | null };

export function checkLink(href: string, timeout = 5000): Promise<LinkState> {
  return new Promise((resolve) => {
    const gone: LinkState = { ok: false, status: null };
    try {
      const url = new URL(href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return resolve(gone);
      const done = (res: http.IncomingMessage) => {
        res.destroy();
        const status = res.statusCode ?? 0;
        resolve({ ok: status > 0 && status < 400, status });
      };
      const req = url.protocol === "https:" ? https.get(url, { timeout, rejectUnauthorized: !LOCAL.test(url.hostname) }, done) : http.get(url, { timeout }, done);
      req.on("timeout", () => req.destroy());
      req.on("error", () => resolve(gone));
      req.on("close", () => resolve(gone));
    } catch {
      resolve(gone);
    }
  });
}
