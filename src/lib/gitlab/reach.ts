import net from "node:net";

/** Whether a host answers (a TCP connection on its HTTPS port) — the VPN is down when GitLab's host doesn't. Kept a few seconds. */
const seen = new Map<string, { at: number; v: { ok: boolean; host: string; error?: string } }>();

export function hostReachable(host: string, port = 443, timeoutMs = 4000): Promise<{ ok: boolean; host: string; error?: string }> {
  const key = `${host}:${port}`;
  const was = seen.get(key);
  if (was && Date.now() - was.at < 5000) return Promise.resolve(was.v);
  return new Promise((resolve) => {
    const done = (v: { ok: boolean; host: string; error?: string }) => {
      seen.set(key, { at: Date.now(), v });
      resolve(v);
    };
    const s = net.connect({ host, port });
    s.setTimeout(timeoutMs);
    s.once("connect", () => {
      s.destroy();
      done({ ok: true, host });
    });
    s.once("timeout", () => {
      s.destroy();
      done({ ok: false, host, error: "no answer" });
    });
    s.once("error", (e) => {
      s.destroy();
      done({ ok: false, host, error: String((e as NodeJS.ErrnoException).code ?? e.message).slice(0, 80) });
    });
  });
}

/** The host a GitLab note lives on (from its link) — null when it isn't known. */
export async function gitlabHostOfNote(note: string): Promise<string | null> {
  const { gitlabItemsByKeys } = await import("./store");
  const url = gitlabItemsByKeys([note]).get(note)?.url;
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}
