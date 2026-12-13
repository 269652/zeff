import type { Problem, ProblemOwner } from "@/lib/problems";

/**
 * Whose a problem is (docs/kernel-and-os.md, "Each problem has an owner"): what it says itself when it was recorded where the part was
 * known, else worked out from its kind and part. A part written in Zeff's language (a flow, a function, a view, a widget, a block, a
 * probe of a plugin) is an app's — the assistant repairs it, on trial; Zeff's own code (a built-in sync, a page, a server call) is the
 * kernel's or the OS's — only the developer repairs it. The package a page belongs to names the plugin and its version. Server only.
 */

/** The installed package a Workspace page belongs to, with its version. */
async function packageOfPage(pageId: number): Promise<{ plugin: string; version: string } | null> {
  try {
    const { listInstalled } = await import("@/plugins/workspace/package-registry");
    for (const p of listInstalled()) if (p.rootId === pageId || Object.values(p.map).includes(pageId)) return { plugin: p.id, version: p.version };
  } catch {
    // (no Workspace in this account)
  }
  return null;
}

export async function ownerOf(p: Pick<Problem, "kind" | "ref" | "owner">): Promise<ProblemOwner> {
  if (p.owner) return p.owner;
  const [head, ...rest] = p.ref.split(":");
  const tail = rest.join(":");
  const page = Number(head);
  const inPackage = Number.isInteger(page) && page > 0 ? await packageOfPage(page) : null;
  switch (p.kind) {
    case "flow":
      return { layer: "app", ...(inPackage ?? {}), part: `flow ${tail || p.ref}` };
    case "view":
      return { layer: "app", ...(inPackage ?? {}), part: `view ${tail || "?"}` };
    case "widget":
      return { layer: "app", ...(inPackage ?? {}), part: `widget${tail ? ` ${tail}` : ""}` };
    case "lambda":
      return { layer: "app", part: `lambda ${p.ref}` };
    case "probe":
    case "task":
      return tail ? { layer: head === "workspace" || head === "core" ? "os" : "app", plugin: head, part: `${p.kind} ${tail}` } : { layer: "os", part: `${p.kind} ${p.ref}` };
    case "sync":
      // (a plugin's sync is a flow of its; the built-in ones are Zeff's code)
      return p.ref.startsWith("flow:") ? { layer: "app", part: `sync ${p.ref.slice(5)}` } : { layer: "kernel", part: `sync ${p.ref}` };
    case "job":
      return { layer: "app", part: `agents board job ${p.ref}` };
    case "drift":
      return { layer: "kernel", part: `reader ${p.ref}` };
    case "page":
    case "action":
      return { layer: "kernel", part: `${p.kind} ${p.ref}` };
    default:
      return { layer: "os", ...(p.ref ? { part: p.ref } : {}) };
  }
}

/** How an owner reads, in a line ("app · team-setup 1.0.1 · probe jira-connected"). */
export const ownerLine = (o: ProblemOwner): string => [o.layer, o.plugin ? `${o.plugin}${o.version ? ` ${o.version}` : ""}` : "", o.part ?? ""].filter(Boolean).join(" · ");
